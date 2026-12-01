# Security and data truth — LinkForge Cloudflare Pages

## Browser workspace

No administrator password is requested, and no persistent campaign records are placed on Cloudflare's public static hosting. Browser records live in origin-scoped IndexedDB and are accessible to JavaScript running on that origin. They may be lost if the browser profile is cleared or storage is disabled. A browser backup contains private publisher and contact information if such information was imported: handle it as sensitive and never check it into a public repository.

The Pages site is publicly reachable. **Browser-only storage is not a substitute for multi-user access control** and is not a secure online CRM for shared teams.

The dashboard's manual tracker accepts no DataForSEO API key, Gmail token or other provider credential. Public health checking fetches only a small allowlist of preconfigured site URLs: no user-supplied hosts, no redirects followed, at most three HEAD requests per site, and a 7-second request timeout. An observed HTTP 200 is not treated as an earned backlink.

The `/api/setup` endpoint returns no secrets. Other `/api/*` routes return a JSON 503 instead of falling through to a cached HTML SPA response. The client never blindly calls `.json()` on a `text/html` response. The earlier single-Worker + D1 backend, with its operator sign-in, was removed; there is no server-side database.

## The Autopilot workflow

- The cycle job, which parses untrusted publisher pages and mail, has a read-only repository token that is not written to disk (`persist-credentials: false`). Only the separate publish job can push to `main`, which redeploys the dashboard. That job gets no secrets, variables, dependency installs or repository scripts. This keeps code execution during a cycle from persisting itself into the dashboard origin, where the owner's control token is stored. The cycle's own secrets are in its environment either way.
- Before anything is published, the public summary is checked twice for email addresses and the vault is checked to be sealed: once in the cycle job and again in the publish job. A summary that fails is uploaded nowhere. The alert job gets only the alert codes, levels, messages and fixes, with addresses masked, plus a `public_guard_failed` alert.
- The `ai_endpoint` dispatch input is public and can be set by anyone holding the dashboard's control token. It may only name `https://backlink-command-center.pages.dev`; any other host stops the run before it starts. The endpoint receives the run's identity token and the page facts a pitch is written from.
- Dispatch inputs, logs and issues carry counts only: no prospect emails, domains, page URLs or names.

## Claims and outcomes

Imported publishers are marked `research`, not `verified_ready`. Browser-only task plans never show as completed work, never send email and never incur DataForSEO charges. HTTP site checks are observations and cannot count as backlinks. Empty performance metrics are displayed as zero or unknown, never fabricated.
