# Security and threat model

LinkForge Autopilot keeps private outreach data in a public repository and is controlled from a public website. This document says what is public, where every secret lives, what each token and workflow job may do, and what stops private data from being published. Recipient rules are in [`RECIPIENT-SAFETY.md`](RECIPIENT-SAFETY.md); how to rotate keys is in [`OPERATIONS.md`](OPERATIONS.md).

## What is public

- **The repository**: all code and workflows, the public summary `public/data/autopilot.json`, the sealed vault `public/data/vault.json` (ciphertext), and the git history of both.
- **The dashboard** at `https://backlink-command-center.pages.dev`: anyone can open it, read the summary and download the vault ciphertext. Everything private on the page is decrypted in the visitor's own browser, and only with the vault key.
- **GitHub Actions**: run logs, the workflow inputs (`dry_run`, `ai_endpoint`, `owner_actions`) and the `linkforge-alert` issues.

The owner's rule for everything public: **counts only**. No prospect email address, publisher domain, page URL or person's name appears in the summary, the logs, the workflow inputs or the issues. Our own 21 domains and pages, the providers' names, and counts may.

## The vault

All private state (prospects, addresses, conversations, suppressions, exchanges, cost ledgers) is one JSON document, sealed by `scripts/autopilot/vault.mjs`:

- **AES-256-GCM**, with the key derived from `LINKFORGE_DATA_KEY` by **PBKDF2**-SHA256 at **210,000** iterations; a fresh random 16-byte salt and 12-byte IV for every seal. Since November 2026 the JSON is gzipped before encryption (format v2). The engine's reader accepts a stored iteration count between 100,000 and 5,000,000.
- The key must be at least 16 characters. The dashboard's "Create a new vault key" generates 24 random bytes (48 hex characters); the setup script generates 24 random bytes in base64url.
- It is opened in two places only: in the cycle job (the key comes from the repository secret) and in the owner's browser with WebCrypto (`public/autopilot-view.js`). The browser keeps the key in its local storage; a `#key=` link puts it there and is removed from the address bar at once. The key is never sent to any server.
- **Threat**: whoever holds the key can open every version of the vault in the git history, not only the current one. Re-sealing with a new key (OPERATIONS.md) protects only versions written afterwards.

## Where secrets live

- **GitHub Actions secrets**: the provider credentials (DataForSEO, Gmail, Verifalia, Hunter, Anthropic, Groq, Gemini, Search Console, Bing, Webclaw, Brave, a custom AI key), `LINKFORGE_DATA_KEY`, `LINKFORGE_SETTINGS` (the ⚙ Settings values as one JSON secret), `LINKFORGE_VAULT_RESET_AT`, and the four owner-pending slots below. GitHub never returns a secret's value, not to the dashboard and not to the owner.
- **How the dashboard saves one**: the value is encrypted in the browser with the repository's public key, as a libsodium sealed box (`public/sealed-box.js` on the vendored TweetNaCl `public/vendor/nacl-fast.min.js`), and sent to GitHub's secrets API with the control token. Credentials are never kept in the browser. The non-credential ⚙ Settings values (your name, postal address, modes and limits) are also kept in that browser's local storage, only to show them in the form.
- **The terminal setup** (`scripts/autopilot/setup.mjs`) pipes each value to `gh secret set` on stdin, never on the command line or to disk, except the generated vault key, which it saves to `.linkforge/autopilot-unlock-key.txt` (git-ignored; CI fails if a `.linkforge` folder is ever committed).
- **In a run**: only the cycle job's "Run Autopilot cycle" step receives the secrets, in its environment. GitHub masks secret values in logs, and the engine replaces every email address in its own log lines with `[email]`. Provider keys travel in request headers: DataForSEO and Verifalia as HTTP Basic authorization, Hunter as `X-API-KEY`, the AI writers in their own authorization headers, Search Console as a short-lived OAuth token minted from the service account, Gmail over TLS (SMTP 465 and IMAP) with the app password. The one exception is Bing Webmaster Tools, whose API takes the key as an `apikey` URL parameter (over HTTPS); `scripts/autopilot/bing.mjs` scrubs it out of every error message it keeps. Each Verifalia job is deleted from Verifalia right after it is read.

## The control token

The dashboard's buttons act through a fine-grained personal access token that the owner creates from the dashboard's "Create control token" link (`public/github-control.js`):

- **Scope**: one repository, with **Actions** and **Secrets** read and write (the link pre-fills both) and an expiry of **366 days**. The owner must choose "Only select repositories"; the default "Public repositories" grants nothing.
- **Storage**: that browser's local storage, or only the tab's memory when the browser blocks storage. It is sent only to `api.github.com`; the dashboard's Content Security Policy allows connections only to the dashboard itself and `api.github.com`.
- **What a stolen token can do**: start, stop, enable, disable, re-run or cancel workflow runs, with any workflow input; and overwrite (never read) any Actions secret, including the credentials, `LINKFORGE_SETTINGS` and the vault key. It cannot read a secret, push code, or change repository variables, so it cannot lift the spend caps (`DATAFORSEO_*_USD`, `WEBCLAW_MONTHLY_CREDITS`, `BRAVE_MONTHLY_REQUESTS`), allow paid Verifalia credits or switch off the `OUTREACH_HOLD` brake. Replacing the vault key starts a fresh vault: Webclaw's and Brave's monthly counts carry over from the last published summary, which the token cannot change, but the DataForSEO cost ledger starts again, so DataForSEO's daily and monthly caps count from zero and only its balance bounds that spend until the month ends. Those counts carry over only from cycles that published, and the token can cancel a run after its searches so that it publishes nothing. The next cycle therefore looks up, in GitHub's own run records (which the token cannot change), every live cycle since the last published one that never published (cancelled, failed or timed out; `scripts/autopilot/unpublished.mjs`) and counts the rest of that day's Webclaw and Brave share as spent before it searches: however many runs are cancelled, at most one day's share of each goes uncounted. DataForSEO's ledger has the same gap; the balance drop it leaves is reported as spend outside Autopilot (`dataforseo_external`), within the balance. Every recipient rule is in the code, so no setting it writes lets mail go to an unverified, suppressed or recently contacted address. It could switch the outreach mode to `send`, raise the daily limits within their ranges (Hunter's up to 50 checks a day, when a Hunter key is saved), or replace the vault key (a fresh vault then holds all sending until the mailbox has been read back). Its `owner_actions` cannot name a prospect without the vault key (see below), and a bare prospect id is rejected unread, so the published counts cannot confirm a guessed page. It can also start the workflow on any existing branch, but only a dry run runs off `main` (see below).
- **Mitigation**: the token works on this one repository only, expires, and can be revoked on GitHub at any time; "Forget token" removes it from a device. Treat a device with a saved token like a password manager.

## Owner actions and the owner-pending slots

- **The `owner_actions` input is public** (Actions UI and run log). A prospect id is not opaque (an unsalted hash of our site and the publisher's page), so the dashboard sends a prospect as a 16-hex token, HMAC-SHA256 of the id keyed with the vault key; only the run, which holds the same key, maps it back (`scripts/autopilot/owner-actions.mjs`). A bare prospect id (the dashboard before 30 November 2026) is rejected as `legacy_id` without being looked up, so its outcome never depends on what the vault holds. Site actions carry our own domain. Every action carries its tap time; at most 50 per input; invalid ones are counted as rejected, never thrown, and nothing logs an id, token or domain.
- **The slots** `LINKFORGE_OWNER_PENDING_1` to `LINKFORGE_OWNER_PENDING_4` are repository secrets, one per device (a random slot number kept in that browser), sealed in the browser like any secret, so writing one needs the token's Secrets permission. A slot holds exactly what a dispatch input would: keyed tokens and our own domains. The workflow passes the slots to the "Run Autopilot cycle" step only, never to the due check, so a slot never starts a run or makes one due, and nothing in it is applied while the vault is closed.
- **Four slots, freed after each cycle**: there are four slots, so at most four devices keep unapplied actions on GitHub at once. A device never writes a slot without GitHub's list of slots (it cannot tell a free one from another device's), and a write whose read-back failed is still that device's. Each cycle publishes the numbers of the slots it applied and the time its run started (a time and numbers only, `summary.owner_actions.slots`); any dashboard with a token then deletes those slots that GitHub last wrote before that time, whichever device wrote them, so a closed, cleared or reset browser never leaves a slot behind. A slot written after the run started is never deleted. The "When this run started" step reads that time from GitHub's API with the job's read-only token.

## Workflow permissions

Each workflow asks for nothing by default and each job only for what it uses.

| Workflow · job | Permissions | Why |
| --- | --- | --- |
| `autopilot.yml` · `autopilot` | `contents: read`, `id-token: write`, `actions: read` | The cycle. It parses untrusted publisher pages and mail, so its repository token can only read and is not written to disk (`persist-credentials: false`). `id-token` mints the identity token for the AI writer; `actions: read` lets it see whether Autopilot is stopped and find earlier live cycles that never published (their Webclaw and Brave spend is then counted). |
| `autopilot.yml` · `publish` | `contents: write` | The only job that may write. It runs on a fresh runner after a successful cycle whose guard passed, gets no secret, variable, dependency install or repository script, re-checks the two files and commits them. |
| `autopilot.yml` · `alert` | `contents: read`, `issues: write` | Opens and closes the alert issues from a reduced file (codes, levels, messages and fixes, with addresses masked). It checks out only `scripts/autopilot/notify.mjs` and never sees the summary, the vault key or untrusted pages. |
| `autopilot-waker.yml` · `wake` | `actions: write`, `contents: read` | Starts the next Autopilot cycle and its own successor; reads only the public summary. |
| `ci.yml` · `test` | `contents: read` | Builds and runs the tests on pushes and pull requests, with no secrets. |

The cycle job's own secrets are in its environment either way; the split keeps code that runs during a cycle from persisting itself into `main`, which the dashboard origin (where the control token lives) is deployed from.

## The public summary and the leak guard

- **By construction**: the summary carries counts, our own sites and pages, stage results, setup booleans and alert texts. Backlinks are counts per site of ours (`backlinkCounts()` in `scripts/autopilot/run.mjs`); publishers, pages, anchors, replies and exchange partners stay in the vault. Alert messages are written to name nobody, and any address in them is masked. `tests/autopilot/public-summary-counts.test.mjs` runs whole cycles and fails if the summary names any host other than our own sites and the providers.
- **The guard**: before anything is published, the summary is checked for an email address and the vault for being sealed (`AES-256-GCM` with ciphertext): once in the cycle job ("Guard against leaking private data") and again in the publish job, on the downloaded files. A summary that fails is uploaded nowhere, nothing is committed, and the owner gets a `public_guard_failed` issue. The guard looks for addresses only; domains and names are kept out by construction and by the tests above.
- **Issues**: the alert job posts only code, level, message and fix, through `clean()` in `scripts/autopilot/notify.mjs`, which masks addresses, defuses @mentions, strips HTML and breaks links.

## The AI writer identity check

The free pitch writer is a Cloudflare Pages Function (`functions/_lib/ai-writer.js`, served at `/api/ai/v1/chat/completions` and `/api/ai/v1/models`) that runs Workers AI. It stores no secret. Each request must carry a GitHub Actions identity token (OIDC) as a bearer token, and `functions/_lib/actions-oidc.js` checks it:

- the RS256 signature against GitHub's published signing keys (cached for an hour, fetched again for an unknown key id);
- the issuer `https://token.actions.githubusercontent.com`, the audience `linkforge-ai-writer`, the expiry and not-before times;
- the repository, which must be `LINKFORGE_REPO` from `wrangler.toml`, and the workflow, which must be that repository's `.github/workflows/autopilot.yml`, on any branch. Anyone with the control token (Actions: write) can start it on any existing branch, so the "Is a cycle due?" step refuses a live cycle anywhere but `main` (a branch's vault predates the owner's pauses and Never-contact marks): off `main` only a dry run runs, and the publish and alert jobs run on `main` only.

Only the cycle job can mint such a token (`id-token: write`). It sends the token and the facts of the publisher page a pitch is written from, so the `ai_endpoint` input may only name `https://backlink-command-center.pages.dev`; any other host, an `http:` URL, a port or credentials in it stop the run before it starts. The endpoint accepts only its listed models, at most 24,000 characters of input and 2,000 output tokens.

## Pages, the dashboard and fetching untrusted pages

- **Headers** (`public/_headers`): a Content Security Policy with `script-src 'self'` and `connect-src 'self' https://api.github.com`, no framing, no referrer, `nosniff`, `noindex`, `no-store`.
- **Functions**: every `/api/*` answer is JSON. There is no server-side database or sign-in. The public asset check fetches only the first three configured asset URLs of a listed site, with `HEAD`, no redirects followed and a 7-second timeout; the browser cannot name a host.
- **Browser storage**: the control token, the vault key, the non-credential settings, the device's kept one-tap actions (prospect ids, on that device only) and the legacy tracker's records live in that browser profile. Anyone with access to the profile has them.
- **Publisher pages and mail** are untrusted input to the cycle job. Page fetches (`fetchPage()` in `scripts/autopilot/util.mjs`) refuse anything but http(s), embedded credentials, `localhost`, `.local`, `.internal`, `.invalid` and `.test` names and IP-address hosts, check every redirect again, cap the body (400 KB by default) and time out. A public hostname that resolves to a private address is not caught by that name check. HTML, sitemaps and robots.txt are parsed in linear time with bounded sizes, so a hostile page cannot stall a cycle.
- **Webclaw search**: api.webclaw.io receives only our own search keywords (site topics, phrases from our pages, our brand and domain names), the country, the language and the API key in the Authorization header. It never receives prospect data, addresses or page content. Webclaw records each query in the owner's Webclaw dashboard. Result titles and snippets stay in the vault and are never published. The engine redacts the key from its logs and the published summary. A dry run never searches with Webclaw: it sends only the free balance read (GET /v1/usage) to check the key, so dry runs spend no Webclaw credit however many are started.

## Claims and outcomes

Nothing on the dashboard is fabricated: a backlink counts only when the link is found on the live page, an HTTP status check is an observation and never a backlink, and empty metrics show as zero or unknown. The legacy manual tracker keeps its records in that browser's IndexedDB; a plan saved there is `planned`, never completed, and never sends email or spends money.
