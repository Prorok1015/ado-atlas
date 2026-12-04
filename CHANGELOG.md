# Changelog

## 1.4.0

### New
- **Board columns** — in Board › by State, hide state columns you don't need and change their order. Saved per project.
- **Test steps as a table** — test cases show their steps as # / Action / Expected result, like Azure DevOps.
- **New connect screen** — paste a link to your project, the token is checked as you paste it, and you pick the project from a list. A checklist shows which token permissions are present and what is limited without the optional ones.
- **Sign in with Microsoft** — one-click sign-in for work and school accounts (a personal access token still works for everyone).
- **AI editor** — select text in a description or comment: fix grammar, make it professional, shorten, expand, translate, or type your own instruction. Results open in a preview with highlighted changes before anything is replaced.
- **AI for work items** — write test steps from a story (creates a linked test case), write acceptance criteria, rewrite as a user story, suggest a title.
- **AI search (beta), redesigned** — shows how your request was understood as removable conditions, flags values that don't exist in your project with a one-click fix, shows the match count before applying, and can be refined. Runs in the background if you minimize it; open it with Ctrl/Cmd+Shift+F.
- **AI summary, redesigned** — opens as a card at the top of the side panel, streams as it writes, skips empty sections, and tells you when the item changed after the summary.
- **Assignee search across the organization**, not just your team.
- **Report a bug** — send a prefilled report by email, Gmail or Outlook, or copy it.

### Improved
- Repeated edits, undo and comments no longer fail with a false "changed by someone else" conflict.
- A token missing one optional permission no longer forces you to reconnect; hints explain what's limited and how to fix it.
- AI search: real Stop, per-request timeouts, consent before sending data to a cloud AI, shorter prompts, one request for cloud models.
- Pickers, dialogs and the side panel header no longer overlap or stretch.
- Full German, Spanish and Russian translations with correct plurals.
- Fewer permissions; no telemetry.

### Changed
- Everything is free. The Pro tier and "coming soon" items were removed; ideas live under Settings › Roadmap & ideas.
- Only Azure DevOps is supported in this release.
