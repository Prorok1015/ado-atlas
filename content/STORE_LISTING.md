# Chrome Web Store listing — copy & answers

Paste these into the Web Store Developer Dashboard. The privacy/homepage URLs
assume GitHub Pages is served from this repo's `docs/` folder at
`https://prorok1015.github.io/ado-atlas/` (see PUBLISHING.md, Phase 2).

- **Homepage URL:** `https://prorok1015.github.io/ado-atlas/`
- **Privacy policy URL:** `https://prorok1015.github.io/ado-atlas/privacy.html`
- **Support email:** `support.ado.atlas@gmail.com`

---

## Product name
ADO Atlas

## Summary / short description (max 132 chars)
Visualize and manage your Azure DevOps work items as a tree, dependency graph, kanban board, and sprint Gantt — in your browser.

## Category
Developer Tools

## Language
English (the extension UI is also available in German, Spanish and Russian)

## Detailed description
ADO Atlas is a fast, no-server way to see and edit your Azure DevOps work items
without leaving your browser. It talks directly to the Azure DevOps REST API
using your Personal Access Token or Microsoft sign-in — there is no ADO Atlas
backend.

What's new in 1.4.0
• Board columns: hide and reorder state columns per project.
• Test cases show their steps as a table.
• New connect screen: paste a project link, the token is checked instantly.
• AI editor and AI search (beta) — see below.
• Full German, Spanish and Russian translations.
Full list: https://github.com/Prorok1015/ado-atlas/blob/main/CHANGELOG.md

Views
• Tree — the parent/child hierarchy of epics, features, stories, tasks and bugs.
• Graph — an interactive dependency/hierarchy graph.
• Board — a kanban grouped by Sprint, State, or Assignee; drag cards to update;
  hide and reorder state columns.
• Sprint Gantt — per-sprint timeline with planned dates and active time.

Work-item editor
• Edit title, state, assignee, priority, sprint, dates, estimate, description
  and acceptance criteria, re-parenting, dependencies, comments and history.
• Test case steps shown as a table (# / Action / Expected result).
• Markdown description with preview, inline images, #N work-item links, and
  drag-drop / paste of files as Azure DevOps attachments.
• @-mentions that send real Azure DevOps notifications; assignee search across
  your organization.
• Format toolbar and keyboard shortcuts; full-screen editor.

AI (optional, beta) — Chrome's on-device model or your own OpenAI / Gemini key
• AI search: describe what you need in plain language; see how it was
  understood before applying, fix values that don't exist in your project with
  one click, and refine.
• AI editor: fix grammar, make professional, shorten, expand, translate, or
  type your own instruction — always previewed before replacing.
• AI summary of a work item with its discussion, right in the side panel.
• Write test steps from a story (creates a linked test case), write acceptance
  criteria, rewrite as a user story, suggest a title.

Filters and bulk actions
• Filters by State, Type, Priority, Assignee, Sprint and Tags; saved presets.
• Bulk edit: select items and set State / Sprint / Priority / Assignee at once.
• Command palette (Ctrl/Cmd+K) to jump to any item or run a quick action.
• Export the current view to CSV or JSON.

Privacy first
• Your token and data stay on your device. The extension contacts only your
  Azure DevOps organization, the Microsoft login service if you use Microsoft
  sign-in, and — only if you add your own key and confirm — the AI provider you
  chose. No analytics, no tracking.
• Files you attach go straight to your Azure DevOps; no local copy is kept.
• The connect screen shows which token permissions are present and what is
  limited without the optional ones.

Everything is free. Ideas that are not built yet are listed under
Settings → Roadmap & ideas; email support.ado.atlas@gmail.com if you need one.

ADO Atlas is an independent project and is not affiliated with or endorsed by
Microsoft. "Azure DevOps" is a trademark of Microsoft Corporation.

Privacy policy: https://prorok1015.github.io/ado-atlas/privacy.html

---

## Privacy practices tab

### Single purpose (required)
ADO Atlas lets a user view and manage their own Azure DevOps work items as a
tree, dependency graph, kanban board, and sprint Gantt chart, by calling the
Azure DevOps REST API directly with the user's own credentials.

### Permission justifications
- **storage** — Persists the user's connection settings (organization, project),
  their Personal Access Token or sign-in tokens, UI preferences, optional AI
  provider keys, and a local cache of recently viewed work items, so the
  extension works across sessions. All of this stays on the user's device.
- **identity** — Powers the optional "Sign in with Microsoft" alternative to a
  PAT (`chrome.identity.launchWebAuthFlow`) for Microsoft Entra ID accounts.
- **alarms** — Schedules the periodic background check for mentions and updates
  on work items the user follows.
- **notifications** — Shows desktop notifications when the user is mentioned in
  a work item or a followed item changes.
- **Host permission `https://dev.azure.com/*`** — The extension's sole function is
  to read and update the user's Azure DevOps work items via the Azure DevOps
  REST API on this host, including attachments the user uploads, authenticated
  loading of inline images, and people search for @-mentions and assignment.
- **Host permission `https://app.vssps.visualstudio.com/*`** — Lists the
  organizations the user can access after Microsoft sign-in (the Azure DevOps
  profile/accounts endpoints live on this host).
- **Host permission `https://login.microsoftonline.com/*`** — Microsoft sign-in
  only: completes the OAuth (PKCE) sign-in and refreshes the access token. Not
  contacted when the user authenticates with a PAT.
- **Optional host permission `https://generativelanguage.googleapis.com/*`** —
  Requested only when the user adds their own Google Gemini API key; used for
  AI search and AI text editing that the user starts.
- **Optional host permission `https://api.openai.com/*`** — Requested only when
  the user adds their own OpenAI API key; used for AI search and AI text editing
  that the user starts.

### Are you using remote code?
**No.** All scripts (including the Cytoscape/dagre libraries) are bundled in the
package; nothing is loaded from a remote URL and no `eval` is used.

### Data usage — what the item collects (disclosures)
- **Authentication information** (Personal Access Token, or Microsoft Entra ID
  OAuth tokens; optional AI provider API keys): stored locally on the device;
  sent only to the service they belong to (Azure DevOps, Microsoft login, the
  chosen AI provider). Never sent to the developer.
- **Website content** (the user's work-item data fetched from Azure DevOps:
  titles, descriptions, comments, attachments, people search results): sent to
  and from the user's own Azure DevOps organization and cached locally. If — and
  only if — the user adds their own cloud AI key and confirms the consent
  prompt, the text the user asks the AI to work on (and, for AI search, the
  search text plus project metadata such as field names, states, sprint/area
  paths, tag names and team member names) is sent to that AI provider. With
  Chrome's on-device model nothing leaves the device.
- The extension does **not** collect location, health, financial/payment info,
  web history, or usage analytics.

### Data usage certifications (check all that apply — all true here)
- I do **not** sell or transfer user data to third parties, outside the
  approved use cases (data goes to the user's own Azure DevOps and, at the
  user's request, to the AI provider whose key the user supplied).
- I do **not** use or transfer user data for purposes unrelated to the item's
  single purpose.
- I do **not** use or transfer user data to determine creditworthiness or for
  lending purposes.

### Privacy policy URL
`https://prorok1015.github.io/ado-atlas/privacy.html`

---

## Test instructions (Developer Dashboard → Package → Test instructions)
Fill in the organization, project and a PAT with **Work Items · Read & write**
and **Project and Team · Read** (90-day expiry). Template:

> 1. Install the extension and click its toolbar icon.
> 2. On the connect screen paste `https://dev.azure.com/<org>/<project>` and the
>    token below, then click Connect.
> 3. Try Tree, Board (by State → Columns), Timeline and Graph; open any item to
>    edit it; test case #30 shows the steps table.
> 4. AI features are optional and need the reviewer's own key or Chrome's
>    on-device model; everything else works without them.
> Token: `<PAT>`

---

## Graphic assets
- **Store icon** 128×128 PNG — `icons/icon-128.png`.
- **Screenshots** 1280×800 — `screenshots/01-…05-*.png` (tree + details, board
  columns, AI search, AI editor, test steps). Taken on a demo project.
- **Promo tiles** — `screenshots/small-promo-tile.png` (440×280) and
  `screenshots/marquee-promo-tile.png` (1400×560).
- Do **not** include Microsoft logos or imagery in any asset.
