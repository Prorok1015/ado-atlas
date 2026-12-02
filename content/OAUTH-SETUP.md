# Microsoft sign-in (Entra ID OAuth) — setup

The full guide is [docs/oauth-setup.html](../docs/oauth-setup.html)
(published at https://prorok1015.github.io/ado-atlas/oauth-setup.html). Summary:

- **Built-in sign-in:** when `App.OAUTH_CONFIG.ado.clientId` in
  `src/app/oauth-config.js` holds a real client ID, users just press **Sign in
  with Microsoft**. Organizations can still use their own registration under
  **Use my own app registration**.
- **Sign-in lasts about a day.** The extension redeems tokens cross-origin, so
  the app must use the *Single-page application* platform, and Entra caps SPA
  refresh tokens at 24 hours. The app then shows "Your Microsoft sign-in
  expired — Sign in again". For long sessions use a PAT.
- **Work/school accounts only.** Personal Microsoft accounts use a PAT.

## App registration settings

| Setting | Value |
|---|---|
| Where | Entra admin center → Identity → Applications → App registrations → New registration |
| Supported account types | Accounts in any organizational directory (Any Microsoft Entra ID tenant - Multitenant) |
| Tenant in `oauth-config.js` | `organizations` |
| Platform / redirect URI | Single-page application, `https://<extension-id>.chromiumapp.org/` |
| API permission | Azure DevOps → Delegated → `user_impersonation` |
| Client secret | none (public client, PKCE) |

The unpacked dev build has a different extension ID than the Web Store item
unless `manifest.json` has `"key"` set to the store item's public key
(Developer Dashboard → item → Package → View public key). Register both
redirect URIs on the same SPA platform.

If a tenant shows "Need admin approval", an admin grants consent
(Enterprise applications → ADO Atlas → Permissions → Grant admin consent), or
the user switches to a PAT.
