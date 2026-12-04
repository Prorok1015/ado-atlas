// Pure, dependency-free helpers shared by api.js / app.js and exercised by
// tests/lib.test.js. No DOM, no chrome, no network — everything here is a
// deterministic function of its inputs. Loaded before api.js in index.html;
// in Node it exports via module.exports.
(function (root, factory) {
  const lib = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = lib;
  root.AdoLib = lib;
  root.timeExprToMath = lib.timeExprToMath;
  root.evaluateMath = lib.evaluateMath;
  root.formatMessage = lib.formatMessage;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // ---- i18n ----
  // Interpolate {placeholder} tokens in a localized template. Pure and
  // deterministic so it lives here (no DOM/chrome) and is unit-tested. Missing
  // params leave their token untouched so gaps are visible rather than silent.
  function formatMessage(template, params) {
    if (!template) return "";
    if (!params) return template;
    return String(template).replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m));
  }

  // ---- WIQL ----
  function wiqlQuote(v) { return String(v).replace(/'/g, "''"); }

  function splitQuotedList(str) {
    const parts = [];
    let current = "";
    let inDouble = false;
    let inSingle = false;
    for (let i = 0; i < str.length; i++) {
      const char = str[i];
      if (char === '"' && !inSingle) {
        inDouble = !inDouble;
        current += char;
      } else if (char === "'" && !inDouble) {
        inSingle = !inSingle;
        current += char;
      } else if (char === ',' && !inDouble && !inSingle) {
        parts.push(current);
        current = "";
      } else {
        current += char;
      }
    }
    parts.push(current);

    return parts.map(x => {
      let s = x.trim();
      if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
        s = s.slice(1, -1);
      }
      return s.trim();
    }).filter(Boolean);
  }

  function parseOperatorValue(v) {
    if (v == null) return { op: "=", value: "" };
    const s = String(v).trim();
    if (s.startsWith(">=")) return { op: ">=", value: s.slice(2).trim() };
    if (s.startsWith("<=")) return { op: "<=", value: s.slice(2).trim() };
    if (s.startsWith("<>")) return { op: "<>", value: s.slice(2).trim() };
    if (s.startsWith(">")) return { op: ">", value: s.slice(1).trim() };
    if (s.startsWith("<")) return { op: "<", value: s.slice(1).trim() };
    if (s.startsWith("=")) return { op: "=", value: s.slice(1).trim() };

    const notContainsMatch = s.match(/^not contains\s+(.*)/i);
    if (notContainsMatch) return { op: "NOT CONTAINS", value: notContainsMatch[1].trim() };

    const containsMatch = s.match(/^contains\s+(.*)/i);
    if (containsMatch) return { op: "CONTAINS", value: containsMatch[1].trim() };

    const notUnderMatch = s.match(/^not under\s+(.*)/i);
    if (notUnderMatch) return { op: "NOT UNDER", value: notUnderMatch[1].trim() };

    const underMatch = s.match(/^under\s+(.*)/i);
    if (underMatch) return { op: "UNDER", value: underMatch[1].trim() };

    const notInMatch = s.match(/^not in\s+(.*)/i);
    if (notInMatch) {
      let val = notInMatch[1].trim();
      if (val.startsWith("(") && val.endsWith(")")) {
        val = val.slice(1, -1).trim();
      }
      const parts = splitQuotedList(val);
      return { op: "NOT IN", value: parts };
    }

    const inMatch = s.match(/^in\s+(.*)/i);
    if (inMatch) {
      let val = inMatch[1].trim();
      if (val.startsWith("(") && val.endsWith(")")) {
        val = val.slice(1, -1).trim();
      }
      const parts = splitQuotedList(val);
      return { op: "IN", value: parts };
    }

    return { op: "=", value: s };
  }

  // of IN; identity fields support the @me sentinel; numeric fields coerce.
  function buildClauses(filterFields, filters) {
    let FC;
    if (typeof window !== 'undefined' && window.FilterCompiler) {
      FC = window.FilterCompiler;
    } else if (typeof globalThis !== 'undefined' && globalThis.FilterCompiler) {
      FC = globalThis.FilterCompiler;
    } else if (typeof module !== 'undefined' && module.exports && typeof require === 'function') {
      FC = require('./filter-compiler.js');
    }
    if (!FC) throw new Error("FilterCompiler is not loaded");
    return FC.compile(filters, filterFields);
  }

  // ---- markdown-lite <-> HTML ----
  function htmlEsc(s) { return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c])); }
  function htmlUnesc(s) {
    return String(s)
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
      .replace(/&quot;/g, "\"").replace(/&#39;/g, "'")
      .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
  }
  function htmlToText(s) {
    if (!s) return "";
    let out = String(s)
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<li[^>]*>/gi, "- ")
      .replace(/<\/li>/gi, "\n")
      .replace(/<\/(p|div|ul|ol|tr|h[1-6])>/gi, "\n")
      .replace(/<[^>]+>/g, "");
    out = htmlUnesc(out);
    out = out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n");
    return out.trim();
  }
  function textToHtml(text) {
    if (text == null) return "";
    const lines = String(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const stripped = lines[i].replace(/^\s+/, "");
      const bullet = stripped.slice(0, 2);
      if (bullet === "- " || bullet === "* ") {
        const items = [];
        while (i < lines.length) {
          const s = lines[i].replace(/^\s+/, "");
          if (s.slice(0, 2) !== "- " && s.slice(0, 2) !== "* ") break;
          items.push("<li>" + htmlEsc(s.slice(2)) + "</li>");
          i++;
        }
        out.push("<ul>" + items.join("") + "</ul>");
        continue;
      }
      if (lines[i].trim() === "") out.push("<br>");
      else out.push("<div>" + htmlEsc(lines[i]) + "</div>");
      i++;
    }
    return out.join("");
  }

  // ---- business-hours overlap ----
  // Seconds of [s,e] (Date objects) that fall inside Mon-Fri [ws,we] local hours,
  // after shifting both endpoints by `offset` hours (team-local window on UTC pair).
  function businessSeconds(s, e, offset, ws, we) {
    if (!s || !e || e <= s) return 0;
    ws = (ws == null ? 9 : ws); we = (we == null ? 17 : we);
    const ms = (offset || 0) * 3600 * 1000;
    const start = new Date(s.getTime() + ms);
    const end = new Date(e.getTime() + ms);
    let total = 0;
    let cur = new Date(start);
    while (cur < end) {
      const day0 = new Date(cur);
      day0.setUTCHours(0, 0, 0, 0);
      if (cur.getUTCDay() !== 0 && cur.getUTCDay() !== 6) {   // Mon-Fri (UTC after shift)
        const a = new Date(Math.max(cur.getTime(), day0.getTime() + ws * 3600 * 1000));
        const b = new Date(Math.min(end.getTime(), day0.getTime() + we * 3600 * 1000));
        if (b > a) total += (b - a) / 1000;
      }
      cur = new Date(day0.getTime() + 24 * 3600 * 1000);
    }
    return total;
  }

  // ---- PAT expiry countdown ----
  // Whole days from `nowMs` (default: now) until the "YYYY-MM-DD" expiry. null if unset/invalid.
  function patDaysLeft(expiry, nowMs) {
    if (!expiry) return null;
    const exp = Date.parse(expiry);
    if (!Number.isFinite(exp)) return null;
    const base = (nowMs == null ? Date.now() : nowMs);
    const today = Date.parse(new Date(base).toISOString().slice(0, 10));
    return Math.round((exp - today) / 86400000);
  }

  // ---- Timeline axis ----
  // Item dates are bare "YYYY-MM-DD" parsed as UTC midnight; "today" must be the user's local
  // calendar day expressed the same way, or it is a day off on either side of UTC midnight.
  function localDayUtc(date) {
    const d = date || new Date();
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  }

  // Continuous day-to-pixel mapping shared by bars, ticks and the today line, at every zoom.
  function timelineX(t, r0, pxPerDay) {
    return Math.round(((t - r0) / 86400000) * pxPerDay);
  }

  // ---- Syntax Highlighting ----
  // Tokens: hl-keyword, hl-string, hl-comment, hl-num, hl-key,
  //         hl-func, hl-type, hl-tag, hl-attr, hl-op, hl-const
  const highlightRegistry = {
    json: [
      { token: "hl-key", regex: /"(?:[^"\\]|\\.)*"(?=\s*:)/g },
      { token: "hl-string", regex: /"(?:[^"\\]|\\.)*"/g },
      { token: "hl-num", regex: /\b-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/g },
      { token: "hl-const", regex: /\b(true|false|null)\b/g }
    ],
    javascript: [
      { token: "hl-comment", regex: /\/\/.*|\/\*[\s\S]*?\*\//g },
      { token: "hl-string", regex: /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g },
      { token: "hl-const", regex: /\b(true|false|null|undefined|NaN|Infinity)\b/g },
      { token: "hl-keyword", regex: /\b(const|let|var|function|class|import|export|return|if|else|for|while|do|switch|case|break|continue|new|typeof|instanceof|try|catch|finally|throw|async|await|yield|default|extends|super|this|of|in|from|delete|void)\b/g },
      { token: "hl-type", regex: /\b(Array|Object|String|Number|Boolean|Map|Set|Promise|RegExp|Date|Error|Symbol|WeakMap|WeakSet|Int8Array|Float64Array)\b/g },
      { token: "hl-func", regex: /\b[a-zA-Z_$][\w$]*(?=\s*\()/g },
      { token: "hl-num", regex: /\b\d+(?:\.\d+)?\b/g },
      { token: "hl-op", regex: /=>|\.{3}|[!=]==?|[<>]=?|&&|\|\||[+\-*/%]=?/g }
    ],
    typescript: [
      { token: "hl-comment", regex: /\/\/.*|\/\*[\s\S]*?\*\//g },
      { token: "hl-string", regex: /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g },
      { token: "hl-const", regex: /\b(true|false|null|undefined|NaN|Infinity)\b/g },
      { token: "hl-keyword", regex: /\b(const|let|var|function|class|import|export|return|if|else|for|while|do|switch|case|break|continue|new|typeof|instanceof|try|catch|finally|throw|async|await|yield|default|extends|super|this|of|in|from|type|interface|enum|namespace|abstract|implements|readonly|declare|as|is|keyof|infer|never|unknown|any|delete|void)\b/g },
      { token: "hl-type", regex: /\b(Array|Object|String|Number|Boolean|Map|Set|Promise|RegExp|Date|Error|Record|Partial|Required|Readonly|Pick|Omit|Exclude|Extract|ReturnType)\b/g },
      { token: "hl-func", regex: /\b[a-zA-Z_$][\w$]*(?=\s*[\(<])/g },
      { token: "hl-num", regex: /\b\d+(?:\.\d+)?\b/g },
      { token: "hl-op", regex: /=>|\.{3}|[!=]==?|[<>]=?|&&|\|\||[+\-*/%]=?|\?\??\.?/g }
    ],
    html: [
      { token: "hl-comment", regex: /<!--[\s\S]*?-->/g },
      { token: "hl-string", regex: /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g },
      { token: "hl-attr", regex: /\b[a-zA-Z-]+(?=\s*=)/g },
      { token: "hl-tag", regex: /(?<=<\/?)[a-zA-Z0-9:-]+/g },
      { token: "hl-op", regex: /[<>\/=]/g }
    ],
    css: [
      { token: "hl-comment", regex: /\/\*[\s\S]*?\*\//g },
      { token: "hl-string", regex: /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|url\([^)]*\)/g },
      { token: "hl-const", regex: /!important/g },
      { token: "hl-func", regex: /\b(var|calc|rgba?|hsla?|linear-gradient|radial-gradient|clamp|min|max|env|attr)(?=\s*\()/g },
      { token: "hl-attr", regex: /\b[a-zA-Z-]+\b(?=\s*:)/g },
      { token: "hl-keyword", regex: /@(media|keyframes|import|font-face|supports|layer|container|property)\b/g },
      { token: "hl-num", regex: /\b-?\d+(?:\.\d+)?(?:px|em|rem|%|s|ms|deg|vw|vh|fr|ch)?\b|#[0-9a-fA-F]{3,8}\b/g },
      { token: "hl-tag", regex: /[.#][\w-]+(?![0-9a-fA-F])|::?[\w-]+/g }
    ],
    python: [
      { token: "hl-comment", regex: /#.*/g },
      { token: "hl-string", regex: /"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|f"(?:[^"\\]|\\.)*"|f'(?:[^'\\]|\\.)*'/g },
      { token: "hl-const", regex: /\b(True|False|None)\b/g },
      { token: "hl-keyword", regex: /\b(def|class|import|from|return|if|elif|else|for|while|try|except|finally|with|as|raise|yield|lambda|pass|break|continue|and|or|not|is|in|async|await|del|global|nonlocal|assert)\b/g },
      { token: "hl-type", regex: /\b(int|float|str|bool|list|dict|tuple|set|bytes|type|object|Exception|range|enumerate|zip|map|filter)\b/g },
      { token: "hl-func", regex: /\b[a-zA-Z_]\w*(?=\s*\()/g },
      { token: "hl-attr", regex: /@\w+/g },
      { token: "hl-num", regex: /\b\d+(?:\.\d+)?\b/g },
      { token: "hl-op", regex: /->|:=|\*\*|\/\/|[!=<>]=|[+\-*\/%@]=?/g }
    ],
    sql: [
      { token: "hl-comment", regex: /--.*|\/\*[\s\S]*?\*\//g },
      { token: "hl-string", regex: /'(?:[^'\\]|\\.)*'/g },
      { token: "hl-const", regex: /\b(NULL|TRUE|FALSE)\b/gi },
      { token: "hl-keyword", regex: /\b(SELECT|FROM|WHERE|INSERT|INTO|UPDATE|SET|DELETE|CREATE|ALTER|DROP|TABLE|INDEX|VIEW|JOIN|INNER|LEFT|RIGHT|OUTER|FULL|CROSS|ON|AND|OR|NOT|IN|BETWEEN|LIKE|ORDER|BY|GROUP|HAVING|LIMIT|OFFSET|AS|DISTINCT|UNION|ALL|EXISTS|CASE|WHEN|THEN|ELSE|END|VALUES|PRIMARY|KEY|FOREIGN|REFERENCES|DEFAULT|CONSTRAINT|CASCADE|TRIGGER|BEGIN|COMMIT|ROLLBACK|GRANT|REVOKE|IF|RETURNING|WITH|RECURSIVE)\b/gi },
      { token: "hl-func", regex: /\b(COUNT|SUM|AVG|MIN|MAX|COALESCE|CAST|CONVERT|CONCAT|SUBSTRING|LENGTH|TRIM|UPPER|LOWER|NOW|EXTRACT|ROW_NUMBER|RANK|DENSE_RANK|LEAD|LAG)\b/gi },
      { token: "hl-type", regex: /\b(INT|INTEGER|BIGINT|SMALLINT|SERIAL|VARCHAR|CHAR|TEXT|BOOLEAN|DATE|TIMESTAMP|TIMESTAMPTZ|FLOAT|DOUBLE|DECIMAL|NUMERIC|UUID|JSONB?|BYTEA|BLOB|CLOB|ARRAY)\b/gi },
      { token: "hl-num", regex: /\b\d+(?:\.\d+)?\b/g },
      { token: "hl-op", regex: /[<>!=]=?|::|&&|\|\|/g }
    ],
    bash: [
      { token: "hl-comment", regex: /#.*/g },
      { token: "hl-string", regex: /"(?:[^"\\]|\\.)*"|'[^']*'/g },
      { token: "hl-keyword", regex: /\b(if|then|else|elif|fi|for|while|do|done|case|esac|function|return|in|local|export|source|set|unset|readonly|declare|eval|exec|trap)\b/g },
      { token: "hl-func", regex: /\b(echo|exit|cd|ls|grep|sed|awk|cat|rm|mv|cp|mkdir|chmod|chown|sudo|apt|yum|npm|node|git|docker|curl|wget|pip|python|bash|sh|read|printf|test|find|sort|xargs|tar|kill|ps|df|du)\b/g },
      { token: "hl-attr", regex: /\$\{?\w+\}?/g },
      { token: "hl-num", regex: /\b\d+(?:\.\d+)?\b/g },
      { token: "hl-op", regex: /\|\||&&|;;|[<>|&;]/g }
    ],
    csharp: [
      { token: "hl-comment", regex: /\/\/.*|\/\*[\s\S]*?\*\/|\/\/\/.*$/gm },
      { token: "hl-string", regex: /"(?:[^"\\]|\\.)*"|@"(?:[^"]|"")*"|\$"(?:[^"\\]|\\.)*"/g },
      { token: "hl-const", regex: /\b(true|false|null)\b/g },
      { token: "hl-keyword", regex: /\b(using|namespace|class|struct|interface|enum|public|private|protected|internal|static|abstract|virtual|override|sealed|readonly|const|new|return|if|else|for|foreach|while|do|switch|case|break|continue|try|catch|finally|throw|async|await|var|partial|yield|where|select|from|in|ref|out|params|typeof|is|as|lock|delegate|event|get|set|value|this|base)\b/g },
      { token: "hl-type", regex: /\b(string|int|bool|void|object|dynamic|decimal|float|double|long|short|byte|char|uint|ulong|ushort|sbyte|nint|nuint|Task|List|Dictionary|IEnumerable|Action|Func|Nullable|Span|Memory|ValueTask)\b/g },
      { token: "hl-func", regex: /\b[A-Z]\w*(?=\s*[\(<])|(?<=\.)\w+(?=\s*\()/g },
      { token: "hl-num", regex: /\b\d+(?:\.\d+)?[fdmLuU]?\b/g },
      { token: "hl-op", regex: /=>|[!=<>]=?|\?\?=?|\?\.|\.\./g }
    ],
    c: [
      { token: "hl-comment", regex: /\/\/.*|\/\*[\s\S]*?\*\//g },
      { token: "hl-string", regex: /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g },
      { token: "hl-const", regex: /\b(NULL|true|false|TRUE|FALSE|EOF|EXIT_SUCCESS|EXIT_FAILURE)\b/g },
      { token: "hl-keyword", regex: /\b(if|else|for|while|do|switch|case|break|continue|return|goto|typedef|struct|union|enum|extern|static|const|volatile|register|inline|sizeof|signed|unsigned|auto|restrict|_Atomic|_Generic|_Static_assert)\b/g },
      { token: "hl-type", regex: /\b(void|int|char|float|double|long|short|size_t|ssize_t|ptrdiff_t|int8_t|int16_t|int32_t|int64_t|uint8_t|uint16_t|uint32_t|uint64_t|bool|FILE|wchar_t)\b/g },
      { token: "hl-attr", regex: /^\s*#\s*\w+/gm },
      { token: "hl-func", regex: /\b[a-zA-Z_]\w*(?=\s*\()/g },
      { token: "hl-num", regex: /\b\d+(?:\.\d+)?[fFlLuU]*\b|0x[0-9a-fA-F]+\b/g },
      { token: "hl-op", regex: /->|\+\+|--|<<|>>|[!=<>]=?|&&|\|\||[+\-*\/%&|^~]=?/g }
    ],
    cpp: [
      { token: "hl-comment", regex: /\/\/.*|\/\*[\s\S]*?\*\//g },
      { token: "hl-string", regex: /R"[^(]*\([^)]*\)[^"]*"|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g },
      { token: "hl-const", regex: /\b(true|false|nullptr|NULL|this)\b/g },
      { token: "hl-keyword", regex: /\b(if|else|for|while|do|switch|case|break|continue|return|goto|typedef|struct|union|enum|class|public|private|protected|virtual|override|final|static|const|constexpr|consteval|constinit|extern|inline|explicit|friend|mutable|volatile|register|template|typename|namespace|using|throw|try|catch|noexcept|new|delete|sizeof|alignof|decltype|auto|co_await|co_yield|co_return|concept|requires|export|module|import)\b/g },
      { token: "hl-type", regex: /\b(void|int|char|float|double|long|short|bool|size_t|string|wstring|vector|map|unordered_map|set|unordered_set|list|deque|array|pair|tuple|optional|variant|any|shared_ptr|unique_ptr|weak_ptr|span|string_view|int8_t|int16_t|int32_t|int64_t|uint8_t|uint16_t|uint32_t|uint64_t)\b/g },
      { token: "hl-attr", regex: /^\s*#\s*\w+/gm },
      { token: "hl-func", regex: /\b[a-zA-Z_]\w*(?=\s*[\(<])/g },
      { token: "hl-num", regex: /\b\d+(?:\.\d+)?[fFlLuU]*\b|0x[0-9a-fA-F]+(?:'[0-9a-fA-F]+)*\b/g },
      { token: "hl-op", regex: /->|\+\+|--|<<|>>|<=>|::|[!=<>]=?|&&|\|\||[+\-*\/%&|^~]=?/g }
    ],
    yaml: [
      { token: "hl-comment", regex: /#.*/g },
      { token: "hl-key", regex: /^[ \t]*[\w.\/-]+(?=\s*:)/gm },
      { token: "hl-string", regex: /"(?:[^"\\]|\\.)*"|'[^']*'/g },
      { token: "hl-const", regex: /\b(true|false|null|yes|no|on|off)\b/gi },
      { token: "hl-num", regex: /\b\d+(?:\.\d+)?\b/g }
    ],
    markdown: [
      { token: "hl-keyword", regex: /^#{1,6}\s.*/gm },
      { token: "hl-string", regex: /\*\*[^*]+\*\*|__[^_]+__/g },
      { token: "hl-comment", regex: /^\s*>\s.*/gm },
      { token: "hl-func", regex: /\[[^\]]+\]\([^)]+\)/g },
      { token: "hl-attr", regex: /`[^`]+`/g }
    ]
  };

  const langAliases = {
    js: "javascript",
    ts: "typescript",
    jsx: "javascript",
    tsx: "typescript",
    xml: "html",
    svg: "html",
    py: "python",
    sh: "bash",
    shell: "bash",
    zsh: "bash",
    powershell: "bash",
    ps1: "bash",
    cs: "csharp",
    yml: "yaml",
    md: "markdown",
    h: "c",
    hpp: "cpp",
    cc: "cpp",
    cxx: "cpp",
    "c++": "cpp"
  };

  function highlightCode(code, lang) {
    const h = s => s.replace(/&(?!(?:[a-zA-Z0-9]+|#[0-9]+|#x[0-9a-fA-F]+);)|[<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));
    if (lang) {
      lang = lang.toLowerCase();
      if (langAliases[lang]) {
        lang = langAliases[lang];
      }
    }
    
    if (lang === "json") {
      try {
        const parsed = JSON.parse(code);
        code = JSON.stringify(parsed, null, 2);
      } catch (e) {
        // use code as-is
      }
    }

    const rules = highlightRegistry[lang];
    if (!rules) {
      return h(code);
    }

    const matches = [];
    for (const rule of rules) {
      rule.regex.lastIndex = 0;
      let match;
      while ((match = rule.regex.exec(code)) !== null) {
        if (match[0].length === 0) {
          rule.regex.lastIndex++;
          continue;
        }
        matches.push({
          start: match.index,
          end: rule.regex.lastIndex,
          token: rule.token,
          content: match[0]
        });
      }
    }

    matches.sort((a, b) => {
      if (a.start !== b.start) {
        return a.start - b.start;
      }
      return (b.end - b.start) - (a.end - a.start);
    });

    const accepted = [];
    let lastEnd = 0;
    for (const m of matches) {
      if (m.start >= lastEnd) {
        accepted.push(m);
        lastEnd = m.end;
      }
    }

    let out = "";
    let idx = 0;
    for (const m of accepted) {
      if (m.start > idx) {
        out += h(code.slice(idx, m.start));
      }
      out += `<span class="${m.token}">${h(m.content)}</span>`;
      idx = m.end;
    }
    if (idx < code.length) {
      out += h(code.slice(idx));
    }
    return out;
  }

  // ---- markdown-lite -> HTML (used for work-item Description preview) ----
  // Hardened: the inner escaper covers all five HTML-significant chars, and the
  // link rule requires an https?:// scheme with no whitespace, emitting
  // rel="noopener noreferrer". Non-matching links stay as escaped literal text.
  //
  // opts:
  //   workItemBase  - if set, "#123" gets auto-linked to `<base>/123` (ADO edit URL)
  //   allowImages   - default true; `![alt](https://...)` becomes <img>
  function mdToHtml(src, opts) {
    opts = opts || {};
    const base = (opts.workItemBase || "").replace(/\/+$/, "");
    const allowImg = opts.allowImages !== false;
    const h = s => s.replace(/&(?!(?:[a-zA-Z0-9]+|#[0-9]+|#x[0-9a-fA-F]+);)|[<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));
    // Inline pass: order matters — pull images out BEFORE links so ![]() isn't
    // mistaken for a literal "!" followed by [link](...), and pull @-mentions
    // and #123 BEFORE the regular link rule for the same reason.
    const MENTION_RE = /@\[([^\]\n]{1,80})\]\(([a-f0-9-]{36})\)/gi;
    const IMG_RE     = /!\[([^\]\n]{0,200})\]\(((?:https:\/\/|\/|\?|File\?)[^)\s"<>]+)\)/gi;
    const LINK_RE    = /\[([^\]]+)\]\((https?:\/\/[^)\s"<>]+)\)/g;
    const WID_RE     = /(^|[\s(,;:.\/\-])#(\d{1,8})\b/g;
    function inl(t) {
      let out = h(t)
        .replace(/`([^`]+)`/g, "<code>$1</code>")
        .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
        .replace(/__([^_]+)__/g, "<b>$1</b>")
        .replace(/~~([^~]+)~~/g, "<s>$1</s>")
        .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<i>$2</i>");
      if (allowImg) {
        out = out.replace(IMG_RE, (m, alt, url) => {
          if (!url.startsWith("http")) {
            if (base && url.includes("fileName=")) {
              const projUrl = base.replace(/\/_workitems\/edit\/\d+\/?$/, "");
              const match = url.match(/(?:uid|attachmentId)=([^&]+)/i);
              if (match) {
                url = projUrl + "/_apis/wit/attachments/" + match[1] + "?fileName=" + encodeURIComponent(alt || "image.png");
              } else {
                url = projUrl + (url.startsWith("/") ? "" : "/") + url;
              }
            } else {
              return `![${alt}](${url})`;
            }
          }
          return `<img alt="${alt}" src="${url}" style="max-width:100%">`;
        });
      }
      // @[Name](descriptor) - ADO mention anchor. href stays "#"; the descriptor
      // goes into data-vss-mention exactly so the saved HTML triggers a real
      // notification when round-tripped back.
      out = out.replace(MENTION_RE, (m, name, guid) =>
        `<a href="#" data-vss-mention="version:2.0,${guid}">@${name}</a>`);
      out = out.replace(/@&lt;([a-f0-9-]{36})&gt;/gi, (m, guid) =>
        `<a href="#" data-vss-mention="version:2.0,${guid}">@${guid}</a>`);
      out = out.replace(LINK_RE, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
      if (base) out = autolinkWidOutsideTags(out, base);
      return out;
    }
    // Replace "#NNN" with an anchor ONLY in plain text segments — never inside an
    // existing <a>...</a> (avoids double-linking a #-id that's already a link)
    // or inside <img alt="...">. Walks the string between tags.
    function autolinkWidOutsideTags(s, b) {
      const parts = s.split(/(<a\b[^>]*>[\s\S]*?<\/a>|<[^>]+>)/);
      for (let i = 0; i < parts.length; i += 2) {
        parts[i] = parts[i].replace(WID_RE, (m, pre, id) =>
          `${pre}<a href="${b}/${id}" target="_blank" rel="noopener noreferrer">#${id}</a>`);
      }
      return parts.join("");
    }
    const ls = (src || "").replace(/\r\n/g, "\n").split("\n"); let out = "", ul = false, ol = false, bq = false, code = false, buf = "", codeLang = null;
    const close = () => { if (ul) { out += "</ul>"; ul = false; } if (ol) { out += "</ol>"; ol = false; } if (bq) { out += "</blockquote>"; bq = false; } };
    
    const isTableRow = (line) => line && line.trim().startsWith('|') && line.trim().endsWith('|');
    const isDelimiterRow = (line) => {
      if (!line) return false;
      const trimmed = line.trim();
      return trimmed.startsWith('|') && trimmed.endsWith('|') && /^[|:\s-]+$/.test(trimmed);
    };

    for (let i = 0; i < ls.length; i++) {
      const raw = ls[i];
      const mCode = raw.match(/^```(.*)/);
      if (mCode) {
        if (code) {
          let detectedLang = codeLang;
          if (!detectedLang) {
            const trimmedBuf = buf.trim();
            if (trimmedBuf) {
              try {
                JSON.parse(trimmedBuf);
                detectedLang = "json";
              } catch (e) {
                if (trimmedBuf.startsWith("<")) {
                  detectedLang = "html";
                } else if (/[\w.#:-]+\s*\{[^}]*\}/.test(trimmedBuf) && /(?:margin|padding|color|display|background|border|font|width|height|position|flex|grid)\s*:/.test(trimmedBuf)) {
                  detectedLang = "css";
                } else if (/\b(const|let|function|class|import|export|return|async|await)\b/.test(trimmedBuf) || /\bvar\s+\w/.test(trimmedBuf)) {
                  detectedLang = "javascript";
                } else if (/\b(def|class|import|from|elif|self)\b/.test(trimmedBuf) && /:$/.test(trimmedBuf.split('\n').filter(Boolean).pop() || '')) {
                  detectedLang = "python";
                } else if (/\b(SELECT|FROM|WHERE|INSERT|CREATE|ALTER|DROP|UPDATE|DELETE)\b/i.test(trimmedBuf)) {
                  detectedLang = "sql";
                } else if (/^(\$|#!\/)/.test(trimmedBuf) || /\b(echo|sudo|apt|grep|cd|ls|mkdir|chmod)\b/.test(trimmedBuf)) {
                  detectedLang = "bash";
                } else if (/---/.test(trimmedBuf) && /^\s*[\w.\/-]+\s*:/m.test(trimmedBuf)) {
                  detectedLang = "yaml";
                }
              }
            }
          }
          
          const isExplicit = !!codeLang;
          out += `<pre data-lang="${detectedLang || ''}"${isExplicit ? ' data-explicit="true"' : ''}>` + highlightCode(buf, detectedLang) + "</pre>";
          buf = "";
          code = false;
          codeLang = null;
        } else {
          close();
          code = true;
          codeLang = mCode[1].trim() || null;
        }
        continue;
      }
      if (code) { buf += raw + "\n"; continue; }

      // Parse Markdown Tables
      if (isTableRow(raw) && isDelimiterRow(ls[i + 1])) {
        close();
        const headerCols = raw.split('|').slice(1, -1).map(c => c.trim());
        const alignments = ls[i + 1].split('|').slice(1, -1).map(c => {
          const t = c.trim();
          const left = t.startsWith(':');
          const right = t.endsWith(':');
          if (left && right) return 'center';
          if (right) return 'right';
          if (left) return 'left';
          return '';
        });
        i++; // skip delimiter row
        const rows = [];
        while (i + 1 < ls.length && isTableRow(ls[i + 1])) {
          i++;
          rows.push(ls[i].split('|').slice(1, -1).map(c => c.trim()));
        }
        
        let tableHtml = '<table style="border-collapse:collapse;width:100%;margin:16px 0;"><thead><tr>';
        headerCols.forEach((col, idx) => {
          const align = alignments[idx] ? `text-align:${alignments[idx]};` : '';
          tableHtml += `<th style="border:1px solid var(--line,#333);padding:8px 12px;background:var(--panel2,#1e1e1e);font-weight:600;${align}">${inl(col)}</th>`;
        });
        tableHtml += '</tr></thead><tbody>';
        rows.forEach(row => {
          tableHtml += '<tr>';
          for (let idx = 0; idx < headerCols.length; idx++) {
            const cell = row[idx] || '';
            const align = alignments[idx] ? `text-align:${alignments[idx]};` : '';
            tableHtml += `<td style="border:1px solid var(--line,#333);padding:8px 12px;${align}">${inl(cell)}</td>`;
          }
          tableHtml += '</tr>';
        });
        tableHtml += '</tbody></table>';
        out += tableHtml;
        continue;
      }

      if (/^\s*([-*_])\1\1+\s*$/.test(raw)) { close(); out += "<hr>"; continue; }   // --- / *** / ___
      let m = raw.match(/^(#{1,6})\s+(.*)/); if (m) { close(); const l = Math.min(6, m[1].length + 2); out += `<h${l}>${inl(m[2])}</h${l}>`; continue; }
      m = raw.match(/^\s*>\s?(.*)/); if (m) { if (!bq) { close(); out += "<blockquote>"; bq = true; } else out += "<br>"; out += inl(m[1]); continue; }
      m = raw.match(/^\s*[-*]\s+(.*)/); if (m) {
        if (!ul) { close(); out += "<ul>"; ul = true; }
        let content = m[1];
        let taskPrefix = "";
        if (content.startsWith("[ ] ")) {
          taskPrefix = '<input type="checkbox" disabled style="margin-right:6px;">';
          content = content.slice(4);
        } else if (content.startsWith("[x] ") || content.startsWith("[X] ")) {
          taskPrefix = '<input type="checkbox" checked disabled style="margin-right:6px;">';
          content = content.slice(4);
        }
        out += "<li>" + taskPrefix + inl(content) + "</li>";
        continue;
      }
      m = raw.match(/^\s*\d+\.\s+(.*)/); if (m) { if (!ol) { close(); out += "<ol>"; ol = true; } out += "<li>" + inl(m[1]) + "</li>"; continue; }
      if (!raw.trim()) { if (bq) out += "<br>"; continue; }
      close(); out += "<p>" + inl(raw) + "</p>";
    }
    if (code) out += "<pre>" + h(buf) + "</pre>"; close(); return out;
  }

  // ---- HTML -> markdown-lite (the reverse, so an ADO description round-trips
  // through the editor without losing bold/italic/strike/code/links/headings/
  // lists/blockquotes). Used to populate the Description/AC fields on load. ----
  const TAG_RE = /<\/?(?:[a-zA-Z][a-zA-Z0-9:-]*)\b[^>]*>|<!--[\s\S]*?-->/g;

  function inlineHtmlToMd(s) {
    return String(s)
      .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (m, _t, c) => "**" + c.replace(TAG_RE, "") + "**")
      .replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (m, _t, c) => "*" + c.replace(TAG_RE, "") + "*")
      .replace(/<(s|strike|del)\b[^>]*>([\s\S]*?)<\/\1>/gi, (m, _t, c) => "~~" + c.replace(TAG_RE, "") + "~~")
      .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (m, c) => "`" + c.replace(TAG_RE, "") + "`")
      // Anchors. Three special cases handled BEFORE the generic [text](url):
      //   - ADO mention (data-vss-mention="version:2.0,<descriptor>")  → @[Name](descriptor)
      //   - work-item edit URL ending in /_workitems/edit/<id>          → #<id>
      //   - plain anchor                                                → [text](url)
      .replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (m, attrs, inner) => {
        const text = inner.replace(TAG_RE, "").trim();
        const dm = attrs.match(/\bdata-vss-mention\s*=\s*"version:2\.0,([a-f0-9-]+)"/i);
        if (dm) return "@[" + text.replace(/^@/, "") + "](" + dm[1] + ")";
        const hrefM = attrs.match(/\bhref\s*=\s*"([^"]*)"/i);
        const href = hrefM ? hrefM[1] : "";
        const widM = href.match(/\/_workitems\/edit\/(\d{1,8})(?:[/?#]|$)/);
        if (widM && (text === "#" + widM[1] || text === widM[1])) return "#" + widM[1];
        return href ? "[" + (text || href) + "](" + href + ")" : text;
      })
      // <img src="..." alt="..."> → ![alt](src). Order of attributes varies, so
      // capture them independently and reassemble.
      .replace(/<img\b([^>]*)\/?>/gi, (m, attrs) => {
        const srcM = attrs.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
        const altM = attrs.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
        const src = srcM ? (srcM[1] || srcM[2] || srcM[3] || "") : "";
        const alt = altM ? (altM[1] || altM[2] || altM[3] || "") : "";
        return src ? "![" + alt + "](" + src + ")" : "";
      });
  }
  function htmlToMarkdown(s) {
    if (!s) return "";
    let t = String(s).replace(/\r\n/g, "\n");
    // Strip ACK control characters that ADO injects as sentinels in comment renderedText
    t = t.replace(/\u0006/g, "");
    t = t.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (m, c) => "\n```\n" + htmlUnesc(c.replace(TAG_RE, "")).replace(/\n+$/, "") + "\n```\n");
    t = t.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (m, n, c) => "\n" + "#".repeat(Math.max(1, (+n) - 2)) + " " + inlineHtmlToMd(c).replace(TAG_RE, "").trim() + "\n");
    t = t.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (m, tableContent) => {
      let headerCols = [];
      const theadMatch = tableContent.match(/<thead\b[^>]*>([\s\S]*?)<\/thead>/i);
      const headerSource = theadMatch ? theadMatch[1] : tableContent;
      const trHeadMatch = headerSource.match(/<tr\b[^>]*>([\s\S]*?)<\/tr>/i);
      
      if (trHeadMatch) {
        const thRegex = /<th\b[^>]*>([\s\S]*?)<\/th>/gi;
        let thMatch;
        while ((thMatch = thRegex.exec(trHeadMatch[1])) !== null) {
          headerCols.push(inlineHtmlToMd(thMatch[1]).replace(TAG_RE, "").trim());
        }
      }
      
      if (headerCols.length === 0) {
        const trFirstMatch = tableContent.match(/<tr\b[^>]*>([\s\S]*?)<\/tr>/i);
        if (trFirstMatch) {
          const tdRegex = /<td\b[^>]*>([\s\S]*?)<\/td>/gi;
          let tdMatch;
          while ((tdMatch = tdRegex.exec(trFirstMatch[1])) !== null) {
            headerCols.push(inlineHtmlToMd(tdMatch[1]).replace(TAG_RE, "").trim());
          }
        }
      }
      
      if (headerCols.length === 0) return "";
      
      let dataRows = [];
      const tbodyMatch = tableContent.match(/<tbody\b[^>]*>([\s\S]*?)<\/tbody>/i);
      const bodySource = tbodyMatch ? tbodyMatch[1] : tableContent;
      
      let trSource = bodySource;
      if (!theadMatch && tableContent.includes("</td>")) {
        trSource = bodySource.replace(/<tr\b[^>]*>[\s\S]*?<\/tr>/i, "");
      }
      
      const trRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
      let trMatch;
      while ((trMatch = trRegex.exec(trSource)) !== null) {
        let cols = [];
        const tdRegex = /<td\b[^>]*>([\s\S]*?)<\/td>/gi;
        let tdMatch;
        while ((tdMatch = tdRegex.exec(trMatch[1])) !== null) {
          cols.push(inlineHtmlToMd(tdMatch[1]).replace(TAG_RE, "").trim());
        }
        if (cols.length > 0) {
          dataRows.push(cols);
        }
      }
      
      let mdTable = "\n| " + headerCols.join(" | ") + " |\n";
      mdTable += "| " + headerCols.map(() => "---").join(" | ") + " |\n";
      dataRows.forEach(row => {
        const paddedRow = [];
        for (let i = 0; i < headerCols.length; i++) {
          paddedRow.push(row[i] || "");
        }
        mdTable += "| " + paddedRow.join(" | ") + " |\n";
      });
      return mdTable + "\n";
    });

    t = t.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (m, c) => "\n" + htmlToMarkdown(c).split("\n").map(l => (l ? "> " + l : ">")).join("\n") + "\n");
    t = t.replace(/<ol\b[^>]*>([\s\S]*?)<\/ol>/gi, (m, c) => { let i = 0; return "\n" + c.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (mm, li) => (++i) + ". " + inlineHtmlToMd(li).replace(TAG_RE, "").trim() + "\n"); });
    t = t.replace(/<ul\b[^>]*>([\s\S]*?)<\/ul>/gi, (m, c) => "\n" + c.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (mm, li) => {
      let text = inlineHtmlToMd(li).replace(TAG_RE, "").trim();
      const hasChecked = /<input[^>]*checkbox[^>]*checked/i.test(li);
      const hasUnchecked = /<input[^>]*checkbox/i.test(li);
      if (hasChecked) return "- [x] " + text + "\n";
      if (hasUnchecked) return "- [ ] " + text + "\n";
      return "- " + text + "\n";
    }));
    t = t.replace(/<hr\s*\/?>/gi, "\n---\n");
    t = t.replace(/<br\s*\/?>/gi, "\n");
    t = inlineHtmlToMd(t);
    t = t.replace(/<\/(p|div|tr)>/gi, "\n").replace(/<(p|div)\b[^>]*>/gi, "");
    t = t.replace(TAG_RE, "");                       // strip any remaining tags
    t = htmlUnesc(t);
    t = t.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n");
    return t.trim();
  }

  // ---- Test Case steps (Microsoft.VSTS.TCM.Steps XML) ----
  // Regex tokenizer, not DOMParser: lib.js must run in Node and the service worker.
  // Step text is HTML escaped inside XML; it goes HTML -> markdown -> mdToHtml, the same
  // escape-first path the description preview uses, so no step markup reaches innerHTML raw.
  // Steps after a <compref> are nested inside it in the XML but ADO numbers them flat.
  function xmlUnesc(s) {
    // Single pass so "&amp;lt;" decodes to the text "&lt;", not to "<".
    return String(s).replace(/&(lt|gt|quot|apos|amp|#(\d+)|#x([0-9a-fA-F]+));/g, (m, n, dec, hex) => {
      if (dec || hex) {
        const cp = dec ? parseInt(dec, 10) : parseInt(hex, 16);
        return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
      }
      return { lt: "<", gt: ">", quot: "\"", apos: "'", amp: "&" }[n];
    });
  }
  function stepTextToHtml(raw, formatted) {
    const text = xmlUnesc(raw || "");
    if (!formatted) return text.trim() ? htmlEsc(text.trim()).replace(/\r?\n/g, "<br>") : "";
    const md = htmlToMarkdown(text.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, ""));
    return md ? mdToHtml(md, { allowImages: false }) : "";
  }
  function parseTestSteps(xml) {
    const out = [];
    if (!xml || typeof xml !== "string") return out;
    const TOKEN_RE = /<(\/?)(step|compref|parameterizedString)\b([^>]*?)(\/?)>/gi;
    const attr = (attrs, name) => {
      const m = new RegExp("\\b" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')", "i").exec(attrs);
      return m ? (m[1] != null ? m[1] : m[2]) : "";
    };
    let cur = null, strAt = -1, strFormatted = true, m;
    while ((m = TOKEN_RE.exec(xml))) {
      const closing = !!m[1], tag = m[2].toLowerCase(), attrs = m[3], selfClosing = !!m[4];
      if (tag === "compref") {
        if (closing) continue;
        const ref = parseInt(attr(attrs, "ref"), 10);
        out.push({ index: out.length + 1, kind: "shared", sharedId: Number.isFinite(ref) ? ref : null, action: "", expected: "" });
        cur = null;
      } else if (tag === "step") {
        if (closing) { cur = null; continue; }
        cur = { index: out.length + 1, kind: "step", sharedId: null, action: "", expected: "", strings: 0 };
        out.push(cur);
        if (selfClosing) cur = null;
      } else if (cur) {
        if (!closing && selfClosing) cur.strings++;
        else if (!closing) { strAt = TOKEN_RE.lastIndex; strFormatted = attr(attrs, "isformatted").toLowerCase() !== "false"; }
        else if (strAt >= 0) {
          const html = stepTextToHtml(xml.slice(strAt, m.index), strFormatted);
          if (cur.strings === 0) cur.action = html;
          else if (cur.strings === 1) cur.expected = html;
          cur.strings++;
          strAt = -1;
        }
      }
    }
    return out.map(({ strings, ...s }) => s);
  }

  // Inverse of parseTestSteps for plain-text steps [{action, expected}]: the Microsoft.VSTS.TCM.Steps
  // XML ADO writes itself (formatted HTML paragraphs, XML-escaped; ids start at 2 like ADO's own).
  function buildTestStepsXml(steps) {
    const xmlEsc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const para = t => {
      const v = String(t == null ? "" : t).replace(/\r\n?/g, "\n").trim();
      return v ? "<DIV><P>" + htmlEsc(v).replace(/\n/g, "<BR/>") + "</P></DIV>" : "";
    };
    let n = 1;
    const body = (steps || []).filter(s => s && (String(s.action || "").trim() || String(s.expected || "").trim())).map(s => {
      n++;
      const expected = para(s.expected);
      return `<step id="${n}" type="${expected ? "ValidateStep" : "ActionStep"}">`
        + `<parameterizedString isformatted="true">${xmlEsc(para(s.action))}</parameterizedString>`
        + `<parameterizedString isformatted="true">${xmlEsc(expected)}</parameterizedString><description/></step>`;
    }).join("");
    return `<steps id="0" last="${n}">${body}</steps>`;
  }

  // ---- OAuth (Microsoft Entra ID) URL/encoding helpers ----
  // Pure pieces of the PKCE flow; the crypto + chrome.identity bits live in api.js.

  // base64url (no padding) of a byte array (Uint8Array or number[]).
  function base64UrlEncode(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    const b64 = (typeof btoa !== "undefined") ? btoa(bin) : Buffer.from(bin, "binary").toString("base64");
    return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  // Microsoft v2.0 authorize URL for the auth-code + PKCE flow.
  function oauthAuthorizeUrl({ tenant, clientId, redirectUri, scope, challenge, state }) {
    const p = new URLSearchParams({
      client_id: clientId, response_type: "code", redirect_uri: redirectUri,
      response_mode: "query", scope, code_challenge: challenge, code_challenge_method: "S256", state,
    });
    return `https://login.microsoftonline.com/${encodeURIComponent(tenant || "organizations")}/oauth2/v2.0/authorize?` + p.toString();
  }

  // x-www-form-urlencoded body for the token / refresh request (skips null/undefined).
  function oauthTokenBody(params) {
    const p = new URLSearchParams();
    for (const k of Object.keys(params)) if (params[k] != null) p.append(k, params[k]);
    return p.toString();
  }

  // Extract {code,state,error,error_description} from the redirect URL.
  function parseRedirectParams(redirectUrl) {
    try {
      const q = new URL(redirectUrl).searchParams;
      return { code: q.get("code"), state: q.get("state"), error: q.get("error"), error_description: q.get("error_description") };
    } catch (_) { return {}; }
  }

  // Claims of a JWT (unverified — display only, e.g. the signed-in account). null if malformed.
  function jwtClaims(token) {
    const part = String(token || "").split(".")[1];
    if (!part) return null;
    try {
      const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
      const bin = atob(b64 + "===".slice((b64.length + 3) % 4));
      const json = decodeURIComponent(Array.from(bin, c => "%" + c.charCodeAt(0).toString(16).padStart(2, "0")).join(""));
      const claims = JSON.parse(json);
      return claims && typeof claims === "object" ? claims : null;
    } catch (_) { return null; }
  }

  // ---- Azure DevOps location from a pasted link or a bare org name ----
  // Accepts dev.azure.com/{org}[/{project}/…] and {org}.visualstudio.com[/DefaultCollection][/{project}/…],
  // with or without a scheme. Returns { org, project|null } or null when unrecognised.
  const ADO_ORG_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;
  function parseAdoLocation(text) {
    let s = String(text == null ? "" : text).trim();
    if (!s) return null;
    if (ADO_ORG_RE.test(s)) return { org: s, project: null };
    if (!/^https?:\/\//i.test(s)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return null;
      s = "https://" + s.replace(/^\/+/, "");
    }
    let u;
    try { u = new URL(s); } catch (_) { return null; }
    const dec = p => { try { return decodeURIComponent(p); } catch (_) { return p; } };
    let parts = u.pathname.split("/").filter(Boolean).map(dec);
    const host = u.hostname.toLowerCase();
    let org;
    if (host === "dev.azure.com") {
      org = parts.shift();
    } else {
      const m = /^([a-z0-9-]+)\.visualstudio\.com$/.exec(host);
      if (!m) return null;
      org = m[1];
      if (parts[0] && parts[0].toLowerCase() === "defaultcollection") parts = parts.slice(1);
    }
    if (!org || !ADO_ORG_RE.test(org)) return null;
    const p = (parts[0] || "").trim();
    // "_boards", "_usersSettings"… are org-level pages, not projects.
    return { org, project: p && p[0] !== "_" ? p : null };
  }

  function timeExprToMath(str, workHours) {
    const weekHours = workHours * 5;
    let res = str.toLowerCase();
    res = res.replace(/(\d+(?:\.\d+)?)\s*w/g, '($1 * ' + weekHours + ')');
    res = res.replace(/(\d+(?:\.\d+)?)\s*d/g, '($1 * ' + workHours + ')');
    res = res.replace(/(\d+(?:\.\d+)?)\s*h/g, '($1 * 1)');
    // Support space-separated adjacent terms like "1d 4h" -> "(1 * 8) + (4 * 1)"
    res = res.replace(/\)\s*\(/g, ') + (');
    return res;
  }

  function evaluateMath(str) {
    let pos = 0;
    let hasError = false;
    
    function consume(char) {
      if (str[pos] === char) {
        pos++;
        return true;
      }
      return false;
    }
    
    function skipWhitespace() {
      while (pos < str.length && /\s/.test(str[pos])) {
        pos++;
      }
    }
    
    function parseExpression() {
      let val = parseTerm();
      skipWhitespace();
      while (pos < str.length) {
        if (consume('+')) {
          val += parseTerm();
        } else if (consume('-')) {
          val -= parseTerm();
        } else {
          break;
        }
        skipWhitespace();
      }
      return val;
    }
    
    function parseTerm() {
      let val = parseFactor();
      skipWhitespace();
      while (pos < str.length) {
        if (consume('*')) {
          val *= parseFactor();
        } else if (consume('/')) {
          const den = parseFactor();
          if (den === 0) {
            hasError = true;
            val = 0;
          } else {
            val /= den;
          }
        } else {
          break;
        }
        skipWhitespace();
      }
      return val;
    }
    
    function parseFactor() {
      skipWhitespace();
      if (consume('(')) {
        const val = parseExpression();
        skipWhitespace();
        if (!consume(')')) {
          hasError = true;
        }
        return val;
      }
      
      let start = pos;
      if (str[pos] === '-' || str[pos] === '+') {
        pos++;
      }
      while (pos < str.length && (/[0-9.]/.test(str[pos]))) {
        pos++;
      }
      if (start === pos) {
        hasError = true;
        pos++; // Avoid infinite loop
        return NaN;
      }
      const numStr = str.substring(start, pos);
      const val = parseFloat(numStr);
      if (isNaN(val)) {
        hasError = true;
        return NaN;
      }
      return val;
    }
    
    const result = parseExpression();
    if (hasError || isNaN(result) || pos < str.length) {
      return NaN;
    }
    return result;
  }

  // ---- Board "by State" column layout ----
  // defaultOrder is the orderStates() result; pref = { order: [...], hidden: [...] } saved per
  // project. Saved states come first in saved order, the rest keep their default placement
  // after them; saved entries for states no longer present are ignored (not dropped from the pref).
  function resolveBoardColumns(defaultOrder, pref) {
    const known = new Set(defaultOrder);
    const saved = pref && Array.isArray(pref.order) ? pref.order : [];
    const hiddenSet = new Set(pref && Array.isArray(pref.hidden) ? pref.hidden : []);
    const seen = new Set();
    const order = [];
    saved.filter(s => known.has(s)).concat(defaultOrder).forEach(s => {
      if (!seen.has(s)) { seen.add(s); order.push(s); }
    });
    return {
      order,
      visible: order.filter(s => !hiddenSet.has(s)),
      hidden: order.filter(s => hiddenSet.has(s)),
    };
  }
  function moveBoardColumn(order, state, delta) {
    const out = order.slice();
    const i = out.indexOf(state);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= out.length) return out;
    out.splice(i, 1);
    out.splice(j, 0, state);
    return out;
  }

  // ---- Global / composite work-item ids (BACKEND_PROVIDER_SPEC §13.1) ----
  // A global id is "<providerId>:<nativeId>" (e.g. "ado:123", "jira:PROJ-45") so ids from
  // different providers never collide. The app treats an item id as an OPAQUE STRING; only
  // the owning provider parses its native id out (at the REST boundary). These helpers are
  // the single source of truth for that encoding. Tolerant on decode: a bare native id
  // (no ':') passes through unchanged, so user-typed "123" and legacy URLs still work.
  function gidMake(provider, native) { return String(provider) + ':' + String(native); }
  function gidNative(gid) { const s = String(gid); const i = s.indexOf(':'); return i >= 0 ? s.slice(i + 1) : s; }
  function gidProvider(gid) { const s = String(gid); const i = s.indexOf(':'); return i >= 0 ? s.slice(0, i) : null; }

  // ---- Language display metadata (colors follow GitHub Linguist palette) ----
  const langMeta = {
    json:       { label: 'JSON',       color: '#292929' },
    javascript: { label: 'JavaScript', color: '#f1e05a' },
    typescript: { label: 'TypeScript', color: '#3178c6' },
    html:       { label: 'HTML',       color: '#e34c26' },
    css:        { label: 'CSS',        color: '#563d7c' },
    python:     { label: 'Python',     color: '#3572a5' },
    sql:        { label: 'SQL',        color: '#e38c00' },
    bash:       { label: 'Shell',      color: '#89e051' },
    csharp:     { label: 'C#',         color: '#178600' },
    c:          { label: 'C',          color: '#555555' },
    cpp:        { label: 'C++',        color: '#f34b7d' },
    yaml:       { label: 'YAML',       color: '#cb171e' },
    markdown:   { label: 'Markdown',   color: '#083fa1' },
    '':         { label: 'Text',       color: '#8b949e' }
  };

  function isCompletedState(state) {
    if (!state) return false;
    const targetCat = (globalThis.StateCategory && globalThis.StateCategory.COMPLETED) || 'completed';
    if (globalThis.App && globalThis.App.backend && typeof globalThis.App.backend.getStateCategory === 'function') {
      const cat = globalThis.App.backend.getStateCategory(state);
      if (cat) return cat === targetCat;
    }
    const raw = typeof state === 'object' ? (state.stateCategory || state.state) : String(state);
    if (!raw) return false;
    const cat = (globalThis.stateCategories && globalThis.stateCategories[String(raw).toLowerCase()]);
    return cat ? String(cat).toLowerCase() === 'completed' : false;
  }

  function isInProgressState(state) {
    if (!state) return false;
    const targetCat = (globalThis.StateCategory && globalThis.StateCategory.IN_PROGRESS) || 'inprogress';
    if (globalThis.App && globalThis.App.backend && typeof globalThis.App.backend.getStateCategory === 'function') {
      const cat = globalThis.App.backend.getStateCategory(state);
      if (cat) return cat === targetCat;
    }
    const raw = typeof state === 'object' ? (state.stateCategory || state.state) : String(state);
    if (!raw) return false;
    const cat = (globalThis.stateCategories && globalThis.stateCategories[String(raw).toLowerCase()]);
    return cat ? String(cat).toLowerCase() === 'inprogress' : false;
  }

  function generateBurndownData(items, histories, sprintDates, sprintIterationPath) {
    const dates = sprintDates.map(d => new Date(d));
    const result = [];

    for (const d of dates) {
      const dTime = new Date(d);
      dTime.setUTCHours(23, 59, 59, 999);

      let remainingPoints = 0;
      let remainingTasks = 0;
      let totalPoints = 0;
      let totalTasks = 0;

      for (const item of items) {
        const hist = histories[item.id] || [];

        const createdDateStr = item.createddate || (hist[hist.length - 1] ? hist[hist.length - 1].date : null);
        if (createdDateStr) {
          const createdDate = new Date(createdDateStr);
          if (createdDate > dTime) {
            continue;
          }
        }

        let currentState = item.state;
        let currentEstimate = Number(item.storypoints || item.estimate || 0);
        let currentIteration = item.iteration || '';

        for (const update of hist) {
          const updateDate = new Date(update.date);
          if (updateDate > dTime) {
            for (const change of (update.changes || [])) {
              if (change.field === 'State') {
                currentState = change.from;
              } else if (change.field === 'Estimate') {
                currentEstimate = change.from;
              } else if (change.field === 'Iteration') {
                currentIteration = change.from;
              }
            }
          }
        }

        if (sprintIterationPath && currentIteration !== sprintIterationPath) {
          continue;
        }

        const est = Number(currentEstimate) || 0;
        const isCompleted = isCompletedState(currentState);

        totalTasks++;
        totalPoints += est;

        if (!isCompleted) {
          remainingTasks++;
          remainingPoints += est;
        }
      }

      result.push({
        date: d.toISOString().slice(0, 10),
        remainingPoints: Math.round(remainingPoints * 10) / 10,
        remainingTasks,
        totalPoints: Math.round(totalPoints * 10) / 10,
        totalTasks
      });
    }

    return result;
  }

  function calculateSprintVelocity(items, histories, sprints) {
    const result = [];

    for (const sprint of sprints) {
      const startOfSprint = new Date(sprint.startDate);
      startOfSprint.setUTCHours(0, 0, 0, 0);

      const endD = new Date(sprint.endDate);
      endD.setUTCHours(23, 59, 59, 999);

      let committedPoints = 0;
      let committedTasks = 0;
      let deliveredPoints = 0;
      let deliveredTasks = 0;

      for (const item of items) {
        const hist = histories[item.id] || [];

        // Committed (at start)
        let commitState = item.state;
        let commitEstimate = Number(item.storypoints || item.estimate || 0);
        let commitIteration = item.iteration || '';

        for (const update of hist) {
          const updateDate = new Date(update.date);
          if (updateDate > startOfSprint) {
            for (const change of (update.changes || [])) {
              if (change.field === 'State') commitState = change.from;
              else if (change.field === 'Estimate') commitEstimate = change.from;
              else if (change.field === 'Iteration') commitIteration = change.from;
            }
          }
        }

        if (commitIteration === sprint.path) {
          const est = Number(commitEstimate) || 0;
          committedPoints += est;
          committedTasks++;
        }

        // Delivered (at end)
        let deliverState = item.state;
        let deliverEstimate = Number(item.storypoints || item.estimate || 0);
        let deliverIteration = item.iteration || '';

        for (const update of hist) {
          const updateDate = new Date(update.date);
          if (updateDate > endD) {
            for (const change of (update.changes || [])) {
              if (change.field === 'State') deliverState = change.from;
              else if (change.field === 'Estimate') deliverEstimate = change.from;
              else if (change.field === 'Iteration') deliverIteration = change.from;
            }
          }
        }

        if (deliverIteration === sprint.path && isCompletedState(deliverState)) {
          const est = Number(deliverEstimate) || 0;
          deliveredPoints += est;
          deliveredTasks++;
        }
      }

      result.push({
        sprintName: sprint.name,
        committedPoints: Math.round(committedPoints * 10) / 10,
        committedTasks,
        deliveredPoints: Math.round(deliveredPoints * 10) / 10,
        deliveredTasks
      });
    }

    return result;
  }

  function calculateTeamThroughput(items, histories, startDate, endDate) {
    const startD = new Date(startDate);
    startD.setUTCHours(0, 0, 0, 0);
    const endD = new Date(endDate);
    endD.setUTCHours(23, 59, 59, 999);

    const result = {};

    for (const item of items) {
      const hist = histories[item.id] || [];

      let completionDate = null;
      let completedBy = null;

      for (let i = hist.length - 1; i >= 0; i--) {
        const update = hist[i];
        const stateChange = (update.changes || []).find(c => c.field === 'State');
        if (stateChange && isCompletedState(stateChange.to)) {
          completionDate = new Date(update.date);
          completedBy = update.by;
          break;
        }
      }

      if (completionDate && completionDate >= startD && completionDate <= endD) {
        let assigneeAtCompletion = item.assigned || 'Unassigned';
        for (const update of hist) {
          const updateDate = new Date(update.date);
          if (updateDate > completionDate) {
            const assignChange = (update.changes || []).find(c => c.field === 'Assigned');
            if (assignChange) {
              assigneeAtCompletion = assignChange.from;
            }
          }
        }

        const name = assigneeAtCompletion || 'Unassigned';
        if (name !== 'Unassigned') {
          result[name] = (result[name] || 0) + 1;
        }
      }
    }

    return result;
  }

  function _longestStreak(dates) {
    if (!dates || dates.length === 0) return 0;
    const uniqueDates = Array.from(new Set(dates)).sort();
    let maxStreak = 0;
    let currentStreak = 0;
    let prevTime = null;

    for (const dStr of uniqueDates) {
      const curTime = new Date(dStr + 'T00:00:00Z');
      if (prevTime === null) {
        currentStreak = 1;
      } else {
        const diffDays = Math.round((curTime - prevTime) / (1000 * 60 * 60 * 24));
        if (diffDays === 1) {
          currentStreak++;
        } else if (diffDays > 1) {
          if (currentStreak > maxStreak) {
            maxStreak = currentStreak;
          }
          currentStreak = 1;
        }
      }
      prevTime = curTime;
    }
    if (currentStreak > maxStreak) {
      maxStreak = currentStreak;
    }
    return maxStreak;
  }

  function _currentStreak(dates) {
    if (!dates || dates.length === 0) return 0;
    const uniqueDates = Array.from(new Set(dates)).sort();
    const lastDateStr = uniqueDates[uniqueDates.length - 1];
    
    const lastDate = new Date(lastDateStr + 'T00:00:00Z');
    const today = new Date();
    
    const todayUTC = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()));
    const lastDateUTC = new Date(Date.UTC(lastDate.getUTCFullYear(), lastDate.getUTCMonth(), lastDate.getUTCDate()));

    const diffDaysToToday = Math.round((todayUTC - lastDateUTC) / (1000 * 60 * 60 * 24));
    
    if (diffDaysToToday > 1) {
      return 0;
    }

    let streak = 0;
    let checkDate = lastDateUTC;

    while (true) {
      const checkStr = checkDate.toISOString().slice(0, 10);
      if (uniqueDates.includes(checkStr)) {
        streak++;
        checkDate.setUTCDate(checkDate.getUTCDate() - 1);
      } else {
        break;
      }
    }
    return streak;
  }

  function _consecutiveWeeks(dates) {
    if (!dates || dates.length === 0) return 0;
    const uniqueDates = Array.from(new Set(dates)).sort();
    
    const getWeekStart = (dateStr) => {
      const d = new Date(dateStr + 'T00:00:00Z');
      const day = d.getUTCDay();
      const diff = d.getUTCDate() - day;
      const sunday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), diff));
      return sunday.getTime();
    };

    const weekStarts = Array.from(new Set(uniqueDates.map(getWeekStart))).sort();
    if (weekStarts.length === 0) return 0;

    let maxWeeks = 0;
    let currentWeeks = 0;
    let prevWeekStart = null;

    const oneWeekMs = 7 * 24 * 60 * 60 * 1000;

    for (const ws of weekStarts) {
      if (prevWeekStart === null) {
        currentWeeks = 1;
      } else {
        const diff = ws - prevWeekStart;
        if (Math.round(diff / oneWeekMs) === 1) {
          currentWeeks++;
        } else if (diff > oneWeekMs) {
          if (currentWeeks > maxWeeks) {
            maxWeeks = currentWeeks;
          }
          currentWeeks = 1;
        }
      }
      prevWeekStart = ws;
    }
    if (currentWeeks > maxWeeks) {
      maxWeeks = currentWeeks;
    }
    return maxWeeks;
  }

  function calculatePlayerStats(items, histories, assigneeName) {
    let completedTasksCount = 0;
    let completedStoryPoints = 0;
    let bugCount = 0;
    const cycleTimes = [];
    const completionDates = [];

    const isCompleted = (state) => {
      if (!state) return false;
      const s = String(state).toLowerCase();
      return s === 'closed' || s === 'done' || s === 'completed' || s === 'resolved' || s === 'removed';
    };

    const isInProgress = (state) => {
      if (!state) return false;
      const s = String(state).toLowerCase();
      return s === 'active' || s === 'doing' || s === 'in progress' || s === 'committed' || s === 'started' || s === 'progress';
    };

    const daysBetween = (d1, d2) => {
      const t1 = new Date(d1).getTime();
      const t2 = new Date(d2).getTime();
      if (isNaN(t1) || isNaN(t2)) return 0;
      const diff = (t2 - t1) / (1000 * 60 * 60 * 24);
      return Math.max(0, Math.round(diff * 10) / 10);
    };

    let weekendCompletions = 0;
    let resolvedBlockedCount = 0;
    const dateCounts = {};
    const daysOfWeekMap = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };

    for (const item of items) {
      if (item.assigned !== assigneeName) continue;
      
      const isBug = (item.type || '').toLowerCase() === 'bug';
      const state = item.state;
      const isDone = isCompleted(state);

      if (isDone) {
        completedTasksCount++;
        const sp = Number(item.storypoints || item.estimate || 0);
        completedStoryPoints += sp;
        if (isBug) bugCount++;

        const tagStr = (item.tags || '').toLowerCase();
        const titleStr = (item.title || '').toLowerCase();
        if (tagStr.includes('blocked') || titleStr.includes('[blocked]')) {
          resolvedBlockedCount++;
        }

        const hist = histories[item.id] || [];
        const chronological = hist.slice().reverse();

        const createdDate = item.createddate || (chronological[0] ? chronological[0].date : null);
        if (createdDate) {
          let completionDate = null;
          for (let i = hist.length - 1; i >= 0; i--) {
            const update = hist[i];
            const stateChange = (update.changes || []).find(c => c.field === 'State');
            if (stateChange && isCompleted(stateChange.to)) {
              completionDate = update.date;
              break;
            }
          }
          if (!completionDate) completionDate = item.changeddate || createdDate;

          let startDate = null;
          for (const update of chronological) {
            const stateChange = (update.changes || []).find(c => c.field === 'State');
            if (stateChange && isInProgress(stateChange.to)) {
              startDate = update.date;
              break;
            }
          }
          if (!startDate) startDate = createdDate;

          const cycle = daysBetween(startDate, completionDate);
          cycleTimes.push(cycle);

          const compD = new Date(completionDate);
          if (!isNaN(compD.getTime())) {
            const dayStr = compD.toISOString().slice(0, 10);
            completionDates.push(dayStr);
            dateCounts[dayStr] = (dateCounts[dayStr] || 0) + 1;
            const dayOfWeek = compD.getDay();
            daysOfWeekMap[dayOfWeek] = (daysOfWeekMap[dayOfWeek] || 0) + 1;
            if (dayOfWeek === 0 || dayOfWeek === 6) {
              weekendCompletions++;
            }
          }
        }
      }
    }

    completionDates.sort();
    const sameDayMaxCombo = Object.keys(dateCounts).length ? Math.max(...Object.values(dateCounts)) : 0;
    const fastestCycleTime = cycleTimes.length ? Math.min(...cycleTimes) : null;

    return {
      completedTasksCount,
      completedStoryPoints: Math.round(completedStoryPoints * 10) / 10,
      bugCount,
      cycleTimes,
      completionDates,
      weekendCompletions,
      sameDayMaxCombo,
      fastestCycleTime,
      resolvedBlockedCount,
      daysOfWeekMap
    };
  }

  function calculateXPAndLevel(playerStats) {
    const xp = (playerStats.completedTasksCount * 100) + (playerStats.completedStoryPoints * 20) + (playerStats.bugCount * 50);
    
    const level = Math.floor(Math.sqrt(xp / 500)) + 1;
    const currentLevelXpStart = Math.pow(level - 1, 2) * 500;
    const nextLevelXpStart = Math.pow(level, 2) * 500;
    
    const xpInLevel = xp - currentLevelXpStart;
    const xpNeededForNextLevel = nextLevelXpStart - currentLevelXpStart;
    const progressPercent = Math.min(100, Math.max(0, Math.round((xpInLevel / xpNeededForNextLevel) * 100)));

    return {
      xp,
      level,
      xpInLevel,
      xpNeededForNextLevel,
      progressPercent
    };
  }

  function calculateAchievements(playerStats) {
    const achievements = [];
    const taskCount = playerStats.completedTasksCount || 0;
    const spCount = playerStats.completedStoryPoints || 0;
    const bugs = playerStats.bugCount || 0;
    const longestStr = _longestStreak(playerStats.completionDates || []);
    const cycles = playerStats.cycleTimes || [];
    const avgCycle = cycles.length ? (cycles.reduce((sum, x) => sum + x, 0) / cycles.length) : null;
    const fastest = playerStats.fastestCycleTime !== undefined && playerStats.fastestCycleTime !== null ? playerStats.fastestCycleTime : (cycles.length ? Math.min(...cycles) : null);
    const maxCombo = playerStats.sameDayMaxCombo || 0;
    const weekendCount = playerStats.weekendCompletions || 0;
    const blockedResolved = playerStats.resolvedBlockedCount || 0;
    const daysMap = playerStats.daysOfWeekMap || { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
    const xpInfo = calculateXPAndLevel(playerStats);
    const totalXp = xpInfo.xp;
    const playerLevel = xpInfo.level;
    const consecutiveWks = _consecutiveWeeks(playerStats.completionDates || []);
    const speedrunClearsCount = cycles.filter(c => c <= 1).length;

    // --- Category 1: ⚔️ Quest Slayer (Task Count Tiers - 10) ---
    const taskTiers = [
      { id: 'task_slayer_1', name: 'Task Slayer I', desc: 'Complete 5 tasks', target: 5, emoji: '⚔️' },
      { id: 'task_slayer_2', name: 'Task Slayer II', desc: 'Complete 15 tasks', target: 15, emoji: '🛡️' },
      { id: 'task_slayer_3', name: 'Task Slayer III', desc: 'Complete 30 tasks', target: 30, emoji: '👑' },
      { id: 'task_slayer_4', name: 'Legendary Hero', desc: 'Complete 50 tasks', target: 50, emoji: '🏆' },
      { id: 'task_slayer_5', name: 'Dungeon Runner', desc: 'Complete 75 tasks', target: 75, emoji: '🏃‍♂️' },
      { id: 'task_slayer_6', name: 'Veteran Mercenary', desc: 'Complete 100 tasks', target: 100, emoji: '⚔️' },
      { id: 'task_slayer_7', name: 'Epic Conqueror', desc: 'Complete 150 tasks', target: 150, emoji: '🎖️' },
      { id: 'task_slayer_8', name: 'Grandmaster Crusader', desc: 'Complete 200 tasks', target: 200, emoji: '🌌' },
      { id: 'task_slayer_9', name: 'God of War', desc: 'Complete 300 tasks', target: 300, emoji: '👑' },
      { id: 'task_slayer_10', name: 'Mythic Overlord', desc: 'Complete 500 tasks', target: 500, emoji: '💎' }
    ];
    taskTiers.forEach(t => {
      achievements.push({
        id: t.id,
        name: t.name,
        desc: t.desc,
        unlocked: taskCount >= t.target,
        progress: taskCount,
        target: t.target,
        emoji: t.emoji
      });
    });

    // --- Category 2: ⚡ Raid Power (Story Points Tiers - 10) ---
    const spTiers = [
      { id: 'velocity_1', name: 'Spark of Energy', desc: 'Deliver 1 Story Point', target: 1, emoji: '⚡' },
      { id: 'velocity_novice', name: 'Velocity Novice', desc: 'Deliver 10 Story Points', target: 10, emoji: '💥' },
      { id: 'velocity_3', name: 'Power Surge', desc: 'Deliver 25 Story Points', target: 25, emoji: '⚡' },
      { id: 'velocity_master', name: 'Velocity Master', desc: 'Deliver 50 Story Points', target: 50, emoji: '🔥' },
      { id: 'velocity_titan', name: 'Raid Titan', desc: 'Deliver 75 Story Points', target: 75, emoji: '🌟' },
      { id: 'velocity_7', name: 'Overclock Engine', desc: 'Deliver 100 Story Points', target: 100, emoji: '⚡' },
      { id: 'velocity_8', name: 'Supernova Output', desc: 'Deliver 200 Story Points', target: 200, emoji: '💥' },
      { id: 'velocity_9', name: 'Celestial Force', desc: 'Deliver 350 Story Points', target: 350, emoji: '🌌' },
      { id: 'velocity_10', name: 'Infinity Generator', desc: 'Deliver 500 Story Points', target: 500, emoji: '💎' },
      { id: 'velocity_11', name: 'Cosmic Singularity', desc: 'Deliver 1000 Story Points', target: 1000, emoji: '👑' }
    ];
    spTiers.forEach(t => {
      achievements.push({
        id: t.id,
        name: t.name,
        desc: t.desc,
        unlocked: spCount >= t.target,
        progress: spCount,
        target: t.target,
        emoji: t.emoji
      });
    });

    // --- Category 3: 👾 Glitch Slayer (Bug Fix Tiers - 10) ---
    const bugTiers = [
      { id: 'bug_hunter_1', name: 'First Exorcism', desc: 'Fix 1 bug', target: 1, emoji: '🐛' },
      { id: 'bug_hunter_2', name: 'Bug Squasher', desc: 'Fix 3 bugs', target: 3, emoji: '🧹' },
      { id: 'bug_hunter_3', name: 'Bug Exterminator', desc: 'Fix 5 bugs', target: 5, emoji: '👾' },
      { id: 'bug_god', name: 'Glitch Slayer', desc: 'Fix 10 bugs', target: 10, emoji: '🐉' },
      { id: 'bug_hunter_5', name: 'Code Purifier', desc: 'Fix 15 bugs', target: 15, emoji: '✨' },
      { id: 'bug_hunter_6', name: 'Zero-Day Hunter', desc: 'Fix 25 bugs', target: 25, emoji: '🛡️' },
      { id: 'bug_hunter_7', name: 'De-Bugging Wizard', desc: 'Fix 40 bugs', target: 40, emoji: '🧙‍♂️' },
      { id: 'bug_hunter_8', name: 'Anomaly Executioner', desc: 'Fix 60 bugs', target: 60, emoji: '⚡' },
      { id: 'bug_hunter_9', name: 'System Architect', desc: 'Fix 100 bugs', target: 100, emoji: '🏗️' },
      { id: 'bug_hunter_10', name: 'Matrix Restorer', desc: 'Fix 200 bugs', target: 200, emoji: '🌐' }
    ];
    bugTiers.forEach(t => {
      achievements.push({
        id: t.id,
        name: t.name,
        desc: t.desc,
        unlocked: bugs >= t.target,
        progress: bugs,
        target: t.target,
        emoji: t.emoji
      });
    });

    // --- Category 4: 🔥 Daily Streak (Continuous Days - 10) ---
    const streakTiers = [
      { id: 'streak_1', name: 'Daily Habit', desc: '2-day work completion streak', target: 2, emoji: '📅' },
      { id: 'streak_3', name: 'Streak Starter', desc: '3-day work completion streak', target: 3, emoji: '🗓️' },
      { id: 'streak_5', name: 'Streak Warrior', desc: '5-day work completion streak', target: 5, emoji: '🏹' },
      { id: 'streak_7', name: 'Unstoppable Force', desc: '7-day work completion streak', target: 7, emoji: '💎' },
      { id: 'streak_10', name: 'Sprint Marathoner', desc: '10-day work completion streak', target: 10, emoji: '🏃' },
      { id: 'streak_14', name: 'Iron Will', desc: '14-day work completion streak', target: 14, emoji: '🛡️' },
      { id: 'streak_21', name: 'Monthly Crusader', desc: '21-day work completion streak', target: 21, emoji: '🌙' },
      { id: 'streak_30', name: 'Perpetual Motion', desc: '30-day work completion streak', target: 30, emoji: '⚡' },
      { id: 'streak_60', name: 'Eternal Flame', desc: '60-day work completion streak', target: 60, emoji: '🔥' },
      { id: 'streak_100', name: 'Immortal Rhythm', desc: '100-day work completion streak', target: 100, emoji: '👑' }
    ];
    streakTiers.forEach(t => {
      achievements.push({
        id: t.id,
        name: t.name,
        desc: t.desc,
        unlocked: longestStr >= t.target,
        progress: longestStr,
        target: t.target,
        emoji: t.emoji
      });
    });

    // --- Category 5: ⏱️ Speedrun & Agility (Cycle Times - 10) ---
    achievements.push({ id: 'speed_1', name: 'Punctual Clearance', desc: 'Maintain cycle time <= 5 days', unlocked: taskCount >= 1 && avgCycle !== null && avgCycle <= 5, progress: avgCycle !== null ? Math.round(avgCycle * 10) / 10 : 0, target: 5, emoji: '⏱️', isLowerBetter: true });
    achievements.push({ id: 'speed_2', name: 'Swift Operator', desc: 'Maintain cycle time <= 3.5 days', unlocked: taskCount >= 2 && avgCycle !== null && avgCycle <= 3.5, progress: avgCycle !== null ? Math.round(avgCycle * 10) / 10 : 0, target: 3.5, emoji: '🎯', isLowerBetter: true });
    achievements.push({ id: 'speed_demon', name: 'Speed Demon', desc: 'Maintain cycle time <= 2 days', unlocked: taskCount >= 3 && avgCycle !== null && avgCycle <= 2, progress: avgCycle !== null ? Math.round(avgCycle * 10) / 10 : 0, target: 2, emoji: '🚀', isLowerBetter: true });
    achievements.push({ id: 'speedrun_master', name: 'Lightning Reflexes', desc: 'Complete a task in <= 1 day', unlocked: fastest !== null && fastest <= 1, progress: fastest !== null ? Math.round(fastest * 10) / 10 : 0, target: 1, emoji: '⚡', isLowerBetter: true });
    achievements.push({ id: 'speed_half_day', name: 'Half-Day Blitz', desc: 'Complete a task in <= 0.5 days (12h)', unlocked: fastest !== null && fastest <= 0.5, progress: fastest !== null ? Math.round(fastest * 10) / 10 : 0, target: 0.5, emoji: '⚡', isLowerBetter: true });
    achievements.push({ id: 'speed_sub_hour', name: 'Sub-Hour Speedrun', desc: 'Complete a task in <= 0.1 days (~2h)', unlocked: fastest !== null && fastest <= 0.1, progress: fastest !== null ? Math.round(fastest * 10) / 10 : 0, target: 0.1, emoji: '⏱️', isLowerBetter: true });
    achievements.push({ id: 'speedrun_5x', name: 'Speedrun Multi-Clear', desc: 'Perform 3 speedrun clears (<= 1d)', unlocked: speedrunClearsCount >= 3, progress: speedrunClearsCount, target: 3, emoji: '🏎️' });
    achievements.push({ id: 'speedrun_10x', name: 'Speedrun Legend', desc: 'Perform 10 speedrun clears (<= 1d)', unlocked: speedrunClearsCount >= 10, progress: speedrunClearsCount, target: 10, emoji: '⚡' });
    achievements.push({ id: 'time_lord', name: 'Time Lord', desc: 'Maintain average cycle <= 1.5d over 10 tasks', unlocked: taskCount >= 10 && avgCycle !== null && avgCycle <= 1.5, progress: avgCycle !== null ? Math.round(avgCycle * 10) / 10 : 0, target: 1.5, emoji: '⏳', isLowerBetter: true });
    achievements.push({ id: 'hyperspeed', name: 'Hyperspeed Master', desc: 'Complete a task in <= 0.04 days (1h)', unlocked: fastest !== null && fastest <= 0.04, progress: fastest !== null ? Math.round(fastest * 10) / 10 : 0, target: 0.04, emoji: '🚀', isLowerBetter: true });

    // --- Category 6: 🌊 Flow Combos (Same-Day Multi-Kills - 10) ---
    const comboTiers = [
      { id: 'combo_1', name: 'Double Hit', desc: '2 tasks completed in a single day', target: 2, emoji: '⚔️' },
      { id: 'combo_master', name: 'Hyper Flow Combo', desc: '3 tasks completed in a single day', target: 3, emoji: '🌊' },
      { id: 'combo_4', name: 'Triple Threat', desc: '4 tasks completed in a single day', target: 4, emoji: '🔥' },
      { id: 'combo_5', name: 'Multi-Kill', desc: '5 tasks completed in a single day', target: 5, emoji: '💥' },
      { id: 'combo_6', name: 'Unstoppable Rampage', desc: '6 tasks completed in a single day', target: 6, emoji: '🗡️' },
      { id: 'combo_8', name: 'Dominating Streak', desc: '8 tasks completed in a single day', target: 8, emoji: '👑' },
      { id: 'combo_10', name: 'Godlike Output', desc: '10 tasks completed in a single day', target: 10, emoji: '⚡' },
      { id: 'combo_12', name: 'Overkill Surge', desc: '12 tasks completed in a single day', target: 12, emoji: '💥' },
      { id: 'combo_15', name: 'Raid Slaughter', desc: '15 tasks completed in a single day', target: 15, emoji: '🌌' },
      { id: 'combo_20', name: 'Apocalyptic Clearance', desc: '20 tasks completed in a single day', target: 20, emoji: '☄️' }
    ];
    comboTiers.forEach(t => {
      achievements.push({
        id: t.id,
        name: t.name,
        desc: t.desc,
        unlocked: maxCombo >= t.target,
        progress: maxCombo,
        target: t.target,
        emoji: t.emoji
      });
    });

    // --- Category 7: 🌙 Raid Shift & Weekend Warfare (Time & Calendar - 10) ---
    achievements.push({ id: 'weekend_hero', name: 'Weekend Raider', desc: '1 weekend task completed', unlocked: weekendCount >= 1, progress: weekendCount, target: 1, emoji: '🌙' });
    achievements.push({ id: 'weekend_2', name: 'Weekend Warrior', desc: '3 weekend tasks completed', unlocked: weekendCount >= 3, progress: weekendCount, target: 3, emoji: '🌌' });
    achievements.push({ id: 'weekend_3', name: 'Night Shift Defender', desc: '5 weekend tasks completed', unlocked: weekendCount >= 5, progress: weekendCount, target: 5, emoji: '🔮' });
    achievements.push({ id: 'weekend_10', name: 'Overtime Overlord', desc: '10 weekend tasks completed', unlocked: weekendCount >= 10, progress: weekendCount, target: 10, emoji: '👑' });
    achievements.push({ id: 'day_monday', name: 'Monday Kickstart', desc: 'Complete a task on Monday', unlocked: daysMap[1] >= 1, progress: daysMap[1], target: 1, emoji: '🌅' });
    achievements.push({ id: 'day_friday', name: 'Friday Clearance', desc: 'Complete a task on Friday', unlocked: daysMap[5] >= 1, progress: daysMap[5], target: 1, emoji: '🍹' });
    achievements.push({ id: 'day_wednesday', name: 'Mid-Week Surge', desc: 'Complete a task on Wednesday', unlocked: daysMap[3] >= 1, progress: daysMap[3], target: 1, emoji: '⚡' });
    achievements.push({ id: 'day_thursday', name: 'Thursday Push', desc: 'Complete a task on Thursday', unlocked: daysMap[4] >= 1, progress: daysMap[4], target: 1, emoji: '🛡️' });
    achievements.push({ id: 'day_tuesday', name: 'Tuesday Pacing', desc: 'Complete a task on Tuesday', unlocked: daysMap[2] >= 1, progress: daysMap[2], target: 1, emoji: '🏃' });
    const fullWeekActive = Object.values(daysMap).filter(v => v > 0).length;
    achievements.push({ id: 'full_week_hero', name: 'Calendar Conqueror', desc: 'Complete tasks across all 7 days of the week', unlocked: fullWeekActive >= 7, progress: fullWeekActive, target: 7, emoji: '🗓️' });

    // --- Category 8: 🛡️ Boss Shields & Blocker Destroyer (10) ---
    const blockerTiers = [
      { id: 'blocker_breaker', name: 'Shield Breaker I', desc: 'Resolve 1 blocked task', target: 1, emoji: '🛡️' },
      { id: 'blocker_2', name: 'Shield Breaker II', desc: 'Resolve 2 blocked tasks', target: 2, emoji: '⚔️' },
      { id: 'blocker_3', name: 'Shield Breaker III', desc: 'Resolve 3 blocked tasks', target: 3, emoji: '🔨' },
      { id: 'blocker_5', name: 'Raid Liberator', desc: 'Resolve 5 blocked tasks', target: 5, emoji: '💥' },
      { id: 'blocker_10', name: 'Obstacle Destroyer', desc: 'Resolve 10 blocked tasks', target: 10, emoji: '🛡️' },
      { id: 'blocker_15', name: 'Unstoppable Juggernaut', desc: 'Resolve 15 blocked tasks', target: 15, emoji: '🗡️' },
      { id: 'blocker_25', name: 'Stun Immunity', desc: 'Resolve 25 blocked tasks', target: 25, emoji: '🌟' },
      { id: 'blocker_35', name: 'Clean Shield Warden', desc: 'Resolve 35 blocked tasks', target: 35, emoji: '✨' },
      { id: 'blocker_50', name: 'Aegis Destroyer', desc: 'Resolve 50 blocked tasks', target: 50, emoji: '💎' },
      { id: 'blocker_100', name: 'Titan Shield Crusher', desc: 'Resolve 100 blocked tasks', target: 100, emoji: '👑' }
    ];
    blockerTiers.forEach(t => {
      achievements.push({
        id: t.id,
        name: t.name,
        desc: t.desc,
        unlocked: blockedResolved >= t.target,
        progress: blockedResolved,
        target: t.target,
        emoji: t.emoji
      });
    });

    // --- Category 9: ✨ Player EXP & Level Milestones (10) ---
    achievements.push({ id: 'xp_lvl_2', name: 'Novice Level 2', desc: 'Reach Player Level 2', unlocked: playerLevel >= 2, progress: playerLevel, target: 2, emoji: '🌟' });
    achievements.push({ id: 'xp_lvl_5', name: 'Adept Level 5', desc: 'Reach Player Level 5', unlocked: playerLevel >= 5, progress: playerLevel, target: 5, emoji: '⚡' });
    achievements.push({ id: 'xp_lvl_10', name: 'Veteran Level 10', desc: 'Reach Player Level 10', unlocked: playerLevel >= 10, progress: playerLevel, target: 10, emoji: '👑' });
    achievements.push({ id: 'xp_lvl_15', name: 'Master Level 15', desc: 'Reach Player Level 15', unlocked: playerLevel >= 15, progress: playerLevel, target: 15, emoji: '🔥' });
    achievements.push({ id: 'xp_lvl_20', name: 'Grandmaster Level 20', desc: 'Reach Player Level 20', unlocked: playerLevel >= 20, progress: playerLevel, target: 20, emoji: '💎' });
    achievements.push({ id: 'xp_lvl_25', name: 'Legend Level 25', desc: 'Reach Player Level 25', unlocked: playerLevel >= 25, progress: playerLevel, target: 25, emoji: '🏆' });
    achievements.push({ id: 'xp_lvl_30', name: 'Mythic Level 30', desc: 'Reach Player Level 30', unlocked: playerLevel >= 30, progress: playerLevel, target: 30, emoji: '🌌' });
    achievements.push({ id: 'exp_overload', name: 'EXP Overload', desc: 'Earn 1,000 total Player EXP', unlocked: totalXp >= 1000, progress: totalXp, target: 1000, emoji: '✨' });
    achievements.push({ id: 'exp_5000', name: 'EXP Millionaire', desc: 'Earn 5,000 total Player EXP', unlocked: totalXp >= 5000, progress: totalXp, target: 5000, emoji: '💰' });
    achievements.push({ id: 'exp_10000', name: 'Level 99 Raid God', desc: 'Earn 10,000 total Player EXP', unlocked: totalXp >= 10000, progress: totalXp, target: 10000, emoji: '👑' });

    // --- Category 10: 🎖️ Guild Consistency & Team Mastery (10) ---
    achievements.push({ id: 'guild_1', name: 'Guild Member', desc: 'Active 1 week', unlocked: consecutiveWks >= 1, progress: consecutiveWks, target: 1, emoji: '📜' });
    achievements.push({ id: 'guild_2', name: 'Guild Defender', desc: 'Active 2 consecutive weeks', unlocked: consecutiveWks >= 2, progress: consecutiveWks, target: 2, emoji: '🛡️' });
    achievements.push({ id: 'guild_mvp', name: 'Guild MVP', desc: 'Active 3 consecutive weeks', unlocked: consecutiveWks >= 3, progress: consecutiveWks, target: 3, emoji: '🎖️' });
    achievements.push({ id: 'guild_4', name: 'Guild Champion', desc: 'Active 4 consecutive weeks', unlocked: consecutiveWks >= 4, progress: consecutiveWks, target: 4, emoji: '👑' });
    achievements.push({ id: 'guild_6', name: 'Guild Captain', desc: 'Active 6 consecutive weeks', unlocked: consecutiveWks >= 6, progress: consecutiveWks, target: 6, emoji: '⚔️' });
    achievements.push({ id: 'guild_8', name: 'Guild Commander', desc: 'Active 8 consecutive weeks', unlocked: consecutiveWks >= 8, progress: consecutiveWks, target: 8, emoji: '🚩' });
    achievements.push({ id: 'guild_12', name: 'Quarterly Legend', desc: 'Active 12 consecutive weeks', unlocked: consecutiveWks >= 12, progress: consecutiveWks, target: 12, emoji: '🏆' });
    achievements.push({ id: 'guild_26', name: 'Half-Year Titan', desc: 'Active 26 consecutive weeks', unlocked: consecutiveWks >= 26, progress: consecutiveWks, target: 26, emoji: '💎' });
    achievements.push({ id: 'guild_52', name: 'Year-Round Hero', desc: 'Active 52 consecutive weeks', unlocked: consecutiveWks >= 52, progress: consecutiveWks, target: 52, emoji: '🌌' });
    
    // Achievement #100: Hall of Fame (Unlocked 50+ total achievements)
    const unlockedCount = achievements.filter(a => a.unlocked).length;
    achievements.push({ id: 'hall_of_fame', name: 'Hall of Fame Omnipresence', desc: 'Unlock 50 or more achievements', unlocked: unlockedCount >= 50, progress: unlockedCount, target: 50, emoji: '🏆' });

    return achievements;
  }

  function calculateSprintHealth(deliveredPts, committedPts, activeItems, itemsOver7d, blockedItems, staleItems, totalItems) {
    if (totalItems === 0) return 100;
    
    let score = committedPts > 0 ? (deliveredPts / committedPts) * 100 : 100;
    score = Math.min(100, score);
    
    const safeTotal = Math.max(1, totalItems);
    const blockedPenalty = ((blockedItems || 0) / safeTotal) * 100;
    const stalePenalty = ((staleItems || 0) / safeTotal) * 50;
    const agePenalty = ((itemsOver7d || 0) / safeTotal) * 50;
    
    score = score - blockedPenalty - stalePenalty - agePenalty;
    return Math.max(0, Math.min(100, Math.round(score)));
  }

  function generateSparklinePoints(values, width, height) {
    if (!values || values.length === 0) return '';
    const w = Number(width) || 100;
    const h = Number(height) || 30;
    
    if (values.length === 1) {
      return `0,${h/2} ${w},${h/2}`;
    }

    const min = Math.min(...values);
    const max = Math.max(...values);
    const range = max - min;
    const stepX = w / (values.length - 1);

    return values.map((val, idx) => {
      const x = idx * stepX;
      const y = range === 0 ? h / 2 : h - ((val - min) / range) * h;
      return `${Math.round(x * 10) / 10},${Math.round(y * 10) / 10}`;
    }).join(' ');
  }

  function calculateRaidBoss(items) {
    items = items || [];
    let totalHp = 0;
    let damageDealt = 0;
    let unblockedCount = 0;
    let bugCount = 0;

    items.forEach(item => {
      const isComp = isCompletedState(item.state);
      const sp = Math.max(1, Number(item.storypoints || item.estimate || 1));
      totalHp += sp;
      if (isComp) damageDealt += sp;

      const tagStr = (item.tags || '').toLowerCase();
      const titleStr = (item.title || '').toLowerCase();
      if (tagStr.includes('blocked') || titleStr.includes('[blocked]')) {
        unblockedCount++;
      }
      if ((item.type || '').toLowerCase() === 'bug' || titleStr.includes('bug')) {
        bugCount++;
      }
    });

    if (totalHp === 0) totalHp = 1;
    const currentHp = Math.max(0, totalHp - damageDealt);
    const hpPercent = Math.min(100, Math.max(0, Math.round((currentHp / totalHp) * 100)));
    const criticalHits = unblockedCount;
    const bossName = bugCount > Math.max(1, items.length / 3) ? 'Hydra Bug Lord' : 'Sprint Titan';

    return {
      bossName,
      totalHp,
      currentHp,
      damageDealt,
      criticalHits,
      hpPercent,
      isDefeated: currentHp <= 0 && totalHp > 0
    };
  }

  function calculateFlowCombo(completionDates) {
    if (!completionDates || completionDates.length === 0) {
      return { count: 0, multiplier: 1.0, label: 'No Active Combo' };
    }
    const sorted = completionDates.slice().sort();
    const latestDate = sorted[sorted.length - 1];
    const count = sorted.filter(d => d === latestDate).length;

    let multiplier = 1.0;
    let label = 'No Active Combo';
    if (count >= 6) {
      multiplier = 2.0;
      label = 'ULTRA FLOW (2.0x XP)';
    } else if (count >= 4) {
      multiplier = 1.5;
      label = 'Triple Flow (1.5x XP)';
    } else if (count >= 2) {
      multiplier = 1.25;
      label = 'Double Flow (1.25x XP)';
    }

    return { count, latestDate, multiplier, label };
  }

  function calculateSeasonalTitles(items) {
    items = items || [];
    const statsMap = new Map();
    items.forEach(item => {
      if (!item.assigned || item.assigned === 'Unassigned') return;
      if (!statsMap.has(item.assigned)) {
        statsMap.set(item.assigned, { name: item.assigned, completedPts: 0, completedCount: 0, bugCount: 0 });
      }
      const s = statsMap.get(item.assigned);
      if (isCompletedState(item.state)) {
        s.completedCount++;
        s.completedPts += Number(item.storypoints || item.estimate || 1);
        if ((item.type || '').toLowerCase() === 'bug') s.bugCount++;
      }
    });

    const list = Array.from(statsMap.values());
    if (list.length === 0) return {};

    const mvp = list.slice().sort((a, b) => b.completedPts - a.completedPts)[0];
    const bugHunter = list.slice().sort((a, b) => b.bugCount - a.bugCount)[0];
    const taskmaster = list.slice().sort((a, b) => b.completedCount - a.completedCount)[0];

    const titles = {};
    if (mvp && mvp.completedPts > 0) titles[mvp.name] = { title: 'MVP Titan', badge: '👑' };
    if (bugHunter && bugHunter.bugCount > 0 && bugHunter.name !== (mvp && mvp.name)) {
      titles[bugHunter.name] = { title: 'Bug Exterminator', badge: '👾' };
    }
    if (taskmaster && taskmaster.completedCount > 0 && !titles[taskmaster.name]) {
      titles[taskmaster.name] = { title: 'Speed Demon', badge: '⚡' };
    }

    return titles;
  }

  // People picker: org-wide IdentityPicker hits to show under the team roster. Groups are
  // dropped (a work item can't be assigned to one here); anyone already in the roster, by
  // display name or email, stays in the roster section; org duplicates collapse by email.
  function mergeOrgPeople(roster, org, limit) {
    const key = s => String(s || "").trim().toLowerCase();
    const seen = new Set();
    for (const r of roster || []) {
      const p = typeof r === "string" ? { displayName: r } : (r || {});
      if (p.displayName) seen.add("n:" + key(p.displayName));
      if (p.mail) seen.add("m:" + key(p.mail));
    }
    const out = [];
    for (const p of org || []) {
      if (!p || p.isGroup || !p.displayName) continue;
      const n = "n:" + key(p.displayName), m = p.mail ? "m:" + key(p.mail) : "";
      if (seen.has(n) || (m && seen.has(m))) continue;
      seen.add(n);
      if (m) seen.add(m);
      out.push({ displayName: p.displayName, mail: p.mail || "" });
      if (limit && out.length >= limit) break;
    }
    return out;
  }

  // System.AssignedTo value. "Name<email>" is ADO's "distinct display name" form, which picks
  // one identity even when two people share a display name; a bare name is the fallback.
  function assignedToValue(displayName, mail) {
    const n = String(displayName || "").trim();
    const m = String(mail || "").trim();
    if (!n || !/^[^\s<>@]+@[^\s<>@]+$/.test(m)) return n;
    return n + "<" + m + ">";
  }

  return { formatMessage, wiqlQuote, buildClauses, parseOperatorValue, htmlEsc, htmlUnesc, htmlToText, textToHtml, htmlToMarkdown, parseTestSteps, buildTestStepsXml, businessSeconds, patDaysLeft, localDayUtc, timelineX, mdToHtml, highlightCode,
           highlightRegistry, langAliases, langMeta,
           base64UrlEncode, oauthAuthorizeUrl, oauthTokenBody, parseRedirectParams, jwtClaims, parseAdoLocation, timeExprToMath, evaluateMath,
           gidMake, gidNative, gidProvider, resolveBoardColumns, moveBoardColumn, generateBurndownData, calculateSprintVelocity, calculateTeamThroughput,
           isCompletedState, isInProgressState,
           _longestStreak, _currentStreak, _consecutiveWeeks, calculatePlayerStats, calculateXPAndLevel, calculateAchievements, calculateSprintHealth, generateSparklinePoints,
           calculateRaidBoss, calculateFlowCombo, calculateSeasonalTitles, mergeOrgPeople, assignedToValue };
});
