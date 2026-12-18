# LinkForge v7 — Autopilot

**An autonomous backlink and organic-growth engine for the 21 sites in `functions/_lib/sites.js`.** Every cycle it crawls the owner's sites, ranks the pages worth promoting, finds publishers who would link to them, verifies each editor's published inbox, writes and sends one page-specific pitch and at most one follow-up, reads the replies, and checks the live pages for the links it earned.

It runs in GitHub Actions and publishes to the Cloudflare Pages dashboard by committing two files: a counts-only public summary (`public/data/autopilot.json`) and the encrypted vault that holds every prospect, address and conversation (`public/data/vault.json`). There is no server and no database. Cloudflare only hosts the dashboard and a free AI pitch writer.

Other documents:

- [`OPERATIONS.md`](OPERATIONS.md): the runbook. Daily use from a phone, ▶ Run and ■ Stop, keys and tokens, recovering from a failed cycle, every alert code, repository size.
- [`RECIPIENT-SAFETY.md`](RECIPIENT-SAFETY.md): every rule that decides who may be emailed, with the code and the test that enforce it.
- [`SECURITY.md`](SECURITY.md): what is public, where each secret lives, and what each token and workflow may do.
- [`DIRECT-GSC-OUTREACH.md`](DIRECT-GSC-OUTREACH.md): the optional standalone Python Search Console script, which is not part of Autopilot.

## What one cycle does

```
crawl every owned page ─► measure real demand ─► rank the best URLs ─► plan internal links
        │
        └─► find publishers (free sources first, paid search within caps) ─► qualify each page ─► find the editor's published address
                 │
                 └─► verify the inbox (< 24 h) ─► write a page-specific pitch ─► send or save a Gmail draft ─► one follow-up
                          │
                          └─► read replies, bounces and opt-outs ─► answer or draft ─► re-check pages ─► verified backlinks
```

`scripts/autopilot/run.mjs` runs these stages in order. Each one is isolated: a stage that fails or runs out of time is reported, and the rest still run.

| Stage | What it does |
| --- | --- |
| `rebuild` | Only after a new vault: reads Gmail's Sent folder and All Mail back to restore who was contacted, bounces and opt-outs. Sending waits until it has finished. |
| `crawl` | Reads every sitemap of the 21 sites in full and crawls them progressively: each cycle fetches 60 to 250 pages per site (about a thirtieth of its sitemap) and at most 1,500 in all, configured assets and changed pages first, then pages never fetched, then the oldest; every page is re-read about every 14 days (7 when its sitemap gives no lastmod). Records of pages not fetched this cycle are kept, with full on-page features. |
| `demand` | Search Console impressions and positions, or DataForSEO traffic estimates (refreshed at most weekly per site). |
| `index_monitor`, `search_performance`, `gsc_sitemaps` | Google's URL Inspection status of the important pages, 7-day clicks and impressions per site, and whether each site's sitemaps are submitted, read and free of errors (Search Console, read-only; one token and one property listing per cycle, answers cached for the day). |
| `analytics` | Google Analytics 4, once a day per site, with the same Google credential (read-only): sessions, organic sessions and key events for the last 28 days. Revenue and landing pages stay in the vault; the summary gets counts per site. |
| `requalify`, `second_look` | Re-checks prospects found under older qualification rules before anyone is emailed, and fetches qualified pages that had no address again (when contact discovery has improved, else every 60 days). |
| `prospects` | Finds new publishers from every source below and qualifies each page (topic, page type, language, contact). |
| `bing_submit` | Submits new, changed and Google-ignored pages to Bing, once a day per site. |
| `broken_links` | Finds dead outbound links on qualified pages that our page can replace. |
| `replies` | Reads replies, bounces and opt-outs from Gmail (oldest first, resumable). |
| `sent_check` | Reads Gmail's Sent folder for the last 90 days, so nobody is emailed twice. |
| `screen` | Re-checks the ready queue against the free rules (published address, suppression) without spending a credit. |
| `reply_drafts` | Answers replies. By default (`REPLY_MODE=send`) it answers by itself when every check passes: a plain yes, a neutral reply or a question answered by a checked AI answer that puts nothing off, and a fee request (one polite no: no payment, the page stays free to link; the conversation then closes). Every other answer is a Gmail draft, and drafts are checked against Gmail Drafts each cycle (a vanished, unsent draft is handled again once). Link exchanges are retired: a link-back request is left to you (flagged, no exchange answer), and a yes to an offer made before the retirement gets its confirmation as a draft for you to review (see `RECIPIENT-SAFETY.md`). Automatic answers go out only in the recipient's business hours (else they wait) and never for a reply more than 14 days old. `REPLY_MODE=off` turns all of this off, `EXCHANGE_REPLIES` answers included. |
| `forms` | Prepares ready-to-paste messages for publishers that publish only a contact form, and for publishers whose only address cannot be verified (accept-all or catch-all server, a general inbox) but who publish their own contact form; never one already emailed or bounced. Nothing is ever submitted. |
| `outreach` | Follow-ups first, then first pitches: each inbox gets a fresh mailbox proof, then the email is sent (or saved as a draft). |
| `preverify` | Spends the day's leftover free verification credits on the best inboxes whose send window opens within 20 hours. |
| `link_checks`, `backlink_recheck`, `link_impact`, `exchanges` | Looks for won links on the live pages; keeps every backlink in the vault's ledger and re-reads the due ones (at most 30 pages a cycle, not those just read; links lost only after two misses), checks the pages of ours they point to (at most 20 a cycle); measures the observed Search Console change around each won link against its site (at most 20 links a cycle; an observation, not proof the link caused it); and tracks 3-way exchange obligations. |

## Schedule, as it really runs

- **The send-window waker is the primary scheduler** (`.github/workflows/autopilot-waker.yml`, `scripts/autopilot/waker.mjs`). After every cycle it waits (free on a public repository) and starts the next one: when the next recipient send window opens, at least 2 h after the last cycle (15 min when the window opens after that cycle finished), and otherwise 5 h after the last cycle as a keep-alive. On Sundays with inboxes queued it adds verification cycles at 11, 15 and 19 UTC, so Monday's windows start with verified inboxes. It starts its own successor, so the chain does not depend on GitHub's schedule.
- **GitHub's schedule is the backup**: three cron slots an hour (`:07`, `:23`, `:41`). Its "Is a cycle due?" step starts a cycle only when the last one is `AUTOPILOT_MIN_HOURS` (default 5) hours old, or 2 hours old during the busy hours (weekdays 07–21 UTC, Saturdays 07–18 UTC while Saturday sending is on).
- **The dashboard** starts a cycle with ▶ Run now, Save & run now, and every one-tap action (a run that carries owner actions is always due; any other started run needs 10 minutes since the last cycle). Opening the dashboard on a device with a working control token also starts a catch-up run when the last cycle is more than 7 hours old (at most once per 30 minutes per device, and never while Autopilot is stopped).
- **■ Stop** disables the Autopilot workflow and cancels every run that has not finished. Nothing starts until ▶ Run: the cron backup is disabled with it, the waker ends its chain when it next tries to start a cycle, and a run GitHub had already queued does nothing.

In practice that is 5 to 10 cycles a day (measured 26 November to 1 December 2026). A cycle takes at most about 25 minutes. Emails go out only inside the recipient's business hours: Monday to Friday by region (Europe and the UK 07–16 UTC, US and other generic domains 13–21 UTC, Australia and New Zealand 21–06 UTC, India 03–12 UTC, East Asia 00–09 UTC), plus Saturday 09:00–13:00 in the recipient's own time zone, daylight saving included (`SATURDAY_SENDS`). Sunday never sends.

Manual runs: **Actions → LinkForge Autopilot → Run workflow**, on `main` (on any other branch only a dry run runs; nothing is published or alerted from it). The workflow's inputs are `dry_run` (nothing is sent or committed; see OPERATIONS.md before using it, because paid searches still run), `ai_endpoint` (only `https://backlink-command-center.pages.dev/...`; any other host stops the run) and `owner_actions` (set by the dashboard).

## The dashboard

Open `https://backlink-command-center.pages.dev`. The sidebar opens five primary workspaces: **Command Center**, **Acquire**, **Recover**, **Portfolio** and **Impact**, with contextual access to Sites, Best pages and Indexation. The old manual tracker, which only holds records typed into that browser, is folded under "Legacy tools".

Everything on the page comes from the public summary, which carries counts only. Names, addresses, pages and replies come from the vault, which is decrypted in the browser once the vault key (`LINKFORGE_DATA_KEY`) has been pasted on that device ("Unlock"). The key never leaves the device; a bookmark of `https://…pages.dev/#key=YOUR_KEY` unlocks too, because the part after `#` is never sent to a server.

**Automatic unlock (owner only).** On a device where your GitHub control token is saved, a locked dashboard unlocks by itself: it proves you are the repository owner to GitHub, and a private workflow (`vault-bootstrap.yml`, script `vault-bootstrap`) returns the vault key encrypted to a one-time key that only this browser holds (details in `SECURITY.md`). It shows Authenticating, Recovering secure access, Vault unlocked, Authentication required, or Recovery failed with Retry; pasting the key always works too.

Buttons that change something (▶ Run, ■ Stop, one-tap actions, Settings) need the GitHub control token, pasted once per device under ⚙ Settings, step 1. Without a token the page is read-only; contact-form messages can then only be hidden on that device.

The five primary workspaces are **Command Center**, **Acquire**, **Recover**, **Portfolio** (Sites, Best pages and Indexation), and **Impact**. Hidden workspaces mount on demand; the original pane IDs remain available for contextual links.

Recipient authorization in `contact-permission.mjs` uses `permit_contact` and `revoke_contact` from Acquire. Record permission only when a specific editorial invitation or documented permission and applicable rules have been reviewed. The attestation expires after 30 days and is invalidated by a different address, contact source, publisher page or promoted asset. A verified mailbox does not constitute permission. Automatic delivery is fail-closed; free research and manual review remain available.

The acquisition model in `verified-outcomes.mjs` counts exact, live editorial links from mature publisher cohorts, keeps reply activity separate, and leaves acquisition lift neutral while outcomes are sparse.

### Today

1. **The status hero** says, from the public summary alone: "Running a cycle now", "Stopped", "The last run failed" (with a link to the run log), "No cycle for N hours", "Working, N problems to fix" or "Working on its own". Its four facts are the last cycle, when pitches next go out (or "Drafts only", "Off", "Stopped", "After the credits reset"), emails sent today against today's cap, and engine health. Its buttons are **▶ Run now**, **■ Stop** and **⚙ Settings**.
2. **Your to-do**, most important first: alerts that need action, a control-token problem, publishers who said yes with a condition, overdue return links, replies waiting for an answer, contact-form messages to paste (one optional task in all), return links due within 7 days, how to fund discovery (top up DataForSEO, or add a Webclaw or Brave key), missing required setup, other alerts, and pages that cannot be indexed. Without the vault key the list shows counts and an Unlock form; with it, each reply, return link and form message is its own card.
3. **This week**: emails sent, replies, positive replies, links won and exchanges offered against the previous 7 days; 14-day charts of emails per day (first pitches and follow-ups, with the daily cap) and of new prospects with a usable address; all-time totals.
4. **Prospect pipeline**: how many days of pitches the ready queue holds at the daily cap, how many usable prospects arrive a day, and the last 7 days per source, each tagged free or paid.
5. **Engine room** (folded): health notes with their fixes, sending and the verification ledger, the outreach funnel, each stage of the last cycle, search spend, and the last run log.

### One-tap actions

While Autopilot is on, each tap starts a cycle that applies it first, right after the vault opens and before any stage (`scripts/autopilot/owner-actions.mjs`). A prospect travels as a 16-hex token keyed with the vault key, so the public run input names nobody; our own site domains travel as they are.

| Button | Where | Action | What the next cycle does |
| --- | --- | --- | --- |
| Mark handled | A reply card, or a "said yes, with a condition" card (next to "Open in Gmail" / "Open the draft") | `decided` | Records that you settled it and stops the "waiting for you" reminder. A reply published after the data you were looking at is never settled by that tap. |
| I placed it | A return-link card (next to "Copy HTML & open your page") | `link_placed` | Checks that page of your site for the return link first; the card then says whether it was found. |
| Mark sent | A contact-form message (next to "Copy message & open form") | `form_sent` | The publisher counts as contacted from now, and its page is checked for a link like after an email. |
| Skip | A contact-form message | `form_skip` | Drops the message; a 3-way offer it carried lapses. The publisher stays contacted for 90 days. |
| Never contact | Prospects & links, on each publisher that can still be contacted | `skip` | The publisher (its domain, parents and subdomains) and every address it published or was written at are never contacted again by any path, never found again by discovery, and its prepared form messages leave the queue. |
| ❚❚ Pause / ▶ Resume | Sites, on each site | `pause_site` / `resume_site` | A paused site gets no pitch, follow-up, form message, automatic answer, verification credit, paid search or 3-way partner role; its replies and opt-outs are still read. |

Each action carries the time it was tapped, so one replayed from a device that was offline never undoes a newer pause, resume or decision. While Autopilot is stopped, taps are kept on the device (up to 30 days) and go out with the next ▶ Run pressed there, or by themselves once Autopilot is switched on elsewhere (an open page checks every minute); they never switch Autopilot back on. Each device also keeps its unacknowledged taps in a repository secret (`LINKFORGE_OWNER_PENDING_1` to `LINKFORGE_OWNER_PENDING_4`), which every cycle applies once, so a tap is not lost when the page is closed. With four slots, at most four devices can hold unapplied taps at once; once a cycle has applied a slot, the next dashboard that opens deletes it, whichever device wrote it.

### The other sections

- **Prospects & links**: every publisher with its page, address, our page and status (unlocked), the 3-way exchanges with their due dates, the contact-form queue, and the backlinks (counts when locked, each link when unlocked). "Copy vault key" and "Create a new vault key" are here.
- **Sites**: one row per site: ready, sent, replies, prospects, the page we pitch, and Pause / Resume.
- **Best pages**: the ranked pages worth promoting, with the reasons, and the internal-link plan.
- **Indexation**: sitemap URLs that cannot be indexed (404, server error, noindex, wrong canonical), Google's own index status, Search Console performance and Bing submissions.
- **Learning**: which search patterns, pages and pitch variants earn replies and links.

## Sources, free and paid

| Source | Cost | Needs | Limits |
| --- | --- | --- | --- |
| Link neighbourhood: sites that pages we already qualified recommend | Free | nothing | `AUTOPILOT_NEIGHBOR_PAGES` pages a cycle (default 12), two per site |
| Pages our own articles cite | Free | nothing | only for sites with no email sent and nothing ready yet |
| Publisher deep-dive: a better page on a publisher rejected only for the page a source found | Free | nothing | 15 publishers and 60 requests a cycle; robots.txt honoured; once per 90 days per publisher |
| Hacker News stories (Algolia search API) | Free | nothing | 8 searches a cycle; each search repeated after 30 days at the earliest |
| Second look at qualified pages without an address | Free | nothing | 60 a cycle (fixed), every 60 days or when contact discovery improves |
| Broken-link building on qualified pages | Free | nothing | dead links re-checked seconds before the email |
| Google searches for topic, resource and roundup pages; unlinked brand mentions (every 14 days per site), when Webclaw has no credit left | Paid | DataForSEO | `DATAFORSEO_DAILY_USD` / `DATAFORSEO_MONTHLY_USD` caps; search volume tunes itself between 8 and 40 a cycle |
| Webclaw search (first choice when its key is saved): the same Google-style searches, with real result links | Your Webclaw plan's monthly credits | `WEBCLAW_API_KEY` | `WEBCLAW_MONTHLY_CREDITS` credits in any calendar month and in any 31 days in a row, so in any billing month (default 4000, counted at 10 a search), paced per day at most at the steady rate; only the plan's own credits, never purchased credit packs, while the plan balance can be read (otherwise the monthly cap alone) |
| Brave Search, only when neither Webclaw nor DataForSEO can run a search | Paid plan with an included monthly credit | `BRAVE_SEARCH_API_KEY` | `BRAVE_MONTHLY_REQUESTS` a month (default 900), paced per day |
| Competitor link gap: pages that link to a competitor from their content | Paid | DataForSEO Backlinks API | 2 calls a cycle (fixed), up to 200 rows each, within the DataForSEO caps |
| Page demand: DataForSEO traffic estimates | Paid | DataForSEO | refreshed at most weekly per site, only for sites without Search Console |
| Search Console demand, URL Inspection, performance and sitemaps; Google Analytics | Free | `GSC_SERVICE_ACCOUNT_JSON` | 60 inspections per site per day; Analytics once a day per site |
| Bing URL submission | Free | `BING_WEBMASTER_API_KEY` | once a day per site, within the site's quota |
| Mailbox verification: Verifalia | Free credits only by default | `VERIFALIA_USERNAME` / `VERIFALIA_PASSWORD` | 25 Standard checks a day (the free plan's daily credits); paid packs only with `VERIFALIA_ALLOW_PAID=YES` |
| Mailbox verification: Hunter (second opinion and fallback) | Hunter plan | `HUNTER_API_KEY` | `HUNTER_DAILY_LIMIT` a day, default 0 = never called |
| Pitch writer: Cloudflare Workers AI behind the dashboard | Free on the Workers Free plan | nothing (GitHub identity token) | 10,000 Neurons a day, about 100 pitches; the free plan refuses calls beyond that instead of billing |
| Pitch writer: Groq or Gemini | Free plans | `GROQ_API_KEY` / `GEMINI_API_KEY` | the provider's free-plan limits |
| Pitch writer: Claude | Paid | `ANTHROPIC_API_KEY` | takes precedence over every free writer while a key is saved |
| Gmail: sending, drafts, replies, Sent folder | Free | `GMAIL_ADDRESS` / `GMAIL_APP_PASSWORD` | `OUTREACH_DAILY_LIMIT` a day after the warm-up ramp |

Every discovery source feeds the same qualification, address and send rules; see `RECIPIENT-SAFETY.md`. The writers are tried in this order: Claude when a key is saved; otherwise Groq, Gemini, a custom OpenAI-compatible service, then Workers AI. Output must carry exactly one URL (ours), stay within length and contain no number that is not in the supplied facts; otherwise the template is used and `writer.fallback_reasons` says why.

## Setup

### From the dashboard (about 5 minutes)

1. **⚙ Settings → step 1 → Create control token.** GitHub opens with the name, a 366-day expiry and the permissions pre-filled (Actions and Secrets: read and write). Set **Repository access → Only select repositories → backlink-command-center**, generate it and paste it into the dashboard. It stays in that browser.
2. **Fill in step 2**: DataForSEO login and API password, Gmail address and app password, your name, a Verifalia login (needed to send anything), and the outreach mode. Press **Save & run now**. Every value is encrypted in the browser with the repository's public key (a libsodium sealed box) and stored as a GitHub Actions secret; nobody can read it back. Settings travel together as one encrypted secret, `LINKFORGE_SETTINGS`.
3. **The vault key**: when no key exists yet, use **Create a new vault key** (Prospects & links). It is saved on GitHub and in that browser; "Copy vault key" moves it to other devices.

The Settings panel shows a setup checklist: what is done, what is needed, and what each optional item unlocks. Without any secrets the engine still crawls, ranks pages and builds the internal-link plan; each credential unlocks the next stage.

### From a terminal

```bash
npm ci
gh auth login             # once, if the GitHub CLI is not signed in
npm run autopilot:setup   # scripts/autopilot/setup.mjs
```

The script creates `LINKFORGE_DATA_KEY` when none exists (and saves it to `.linkforge/autopilot-unlock-key.txt`, which git ignores), asks for the credentials and stores them as secrets (values go to `gh` on stdin, never to disk), then starts the first run. It stores your name, the outreach mode, the daily limit and the mailbox checks per day as **repository variables** (`SENDER_NAME`, `OUTREACH_MODE`, `OUTREACH_DAILY_LIMIT`, `EMAIL_VERIFY_DAILY_LIMIT`, `EMAIL_VERIFICATION_ENABLED`). Those work, but the dashboard cannot list variables with its token, so ⚙ Settings shows your name as missing until you save the Settings form once; from then on the saved Settings take precedence over those variables.

## Configuration reference

Where a value comes from, highest precedence first (`loadConfig()` in `scripts/autopilot/run.mjs`):

1. **`OUTREACH_HOLD=YES`** (repository variable) is the emergency brake. The workflow then forces the outreach mode to `off` before the cycle starts, whatever else is set.
2. **⚙ Settings** (the `LINKFORGE_SETTINGS` secret) for the keys marked ⚙ Settings below. A variable of the same name is ignored once a value is saved there, and nothing warns you that it is. Credentials, spend caps, paid verification and the `AUTOPILOT_*` sizes can never come from it.
3. **Repository secrets and variables**, as the workflow's "Run Autopilot cycle" step passes them. A value the workflow does not pass has no effect, however it is set in GitHub.
4. **The defaults below.** An empty or unreadable value falls back to the default, and every number is clamped to its range.

Mailbox verification has its own default: saving a Verifalia login is the opt-in, at 25 checks a day on free credits only, unless the owner said otherwise in ⚙ Settings or with the variables: `EMAIL_VERIFICATION_ENABLED` `YES` or `NO` decides (`YES` without a daily limit: 25), and a daily limit on its own decides too (0 turns verification, and so sending, off). An empty variable counts as unset, and a field emptied in ⚙ Settings goes back to this default. With `VERIFALIA_ALLOW_PAID=YES` there is no default: verification runs only with an explicit daily limit.

Secrets and variables live under **GitHub → Settings → Secrets and variables → Actions**.

| Name | Set where | Default | Range or values | What it does |
| --- | --- | --- | --- | --- |
| `LINKFORGE_DATA_KEY` | Secret · written by the dashboard ("Create a new vault key") or the setup script | none | at least 16 characters | The vault key. Without it the private stages (prospects, mail, link checks) are skipped. |
| `LINKFORGE_DATA_KEY_NEXT` | Secret · written by the dashboard ("New key, keep my data") | none | at least 16 characters | A new vault key that keeps the data. When set, the vault is sealed with it; `LINKFORGE_DATA_KEY` then only opens a vault still sealed with the old key, once, and that run re-seals it with the new key (prospects, conversations, opt-outs and backlinks kept, no mailbox rebuild). "Create a new vault key" and "Save this device's vault key" write both secrets, so they never disagree. |
| `LINKFORGE_VAULT_RESET_AT` | Secret · written by "Create a new vault key" (a variable also works) | none | ISO time | A vault that the saved key cannot open and that was sealed before this time is replaced by a fresh vault, which holds sending until the mailbox is read back. |
| `LINKFORGE_VAULT_FORMAT` | Variable (optional) | v2 | `v3` | Writes the vault as chunks so each cycle commits only what changed (61–69% less repository growth on the benchmark; the file is ~1.7× larger). Every format is always read; delete the variable to go back to v2. See OPERATIONS → Repository growth. |
| `LINKFORGE_SETTINGS` | Secret · written by the dashboard's Settings form | none | JSON | Carries the ⚙ Settings values below. |
| `LINKFORGE_OWNER_PENDING_1`, `LINKFORGE_OWNER_PENDING_2`, `LINKFORGE_OWNER_PENDING_3`, `LINKFORGE_OWNER_PENDING_4` | Secret · written by the dashboard, one per device | none | keyed tokens and our own domains | One-tap actions no cycle has acknowledged yet; each cycle applies each list once. |
| `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD` | Secret · saved by the dashboard | none | API login and API password | Paid Google searches, link gap and traffic estimates. |
| `GMAIL_ADDRESS`, `GMAIL_APP_PASSWORD` | Secret · saved by the dashboard | none | 16-letter app password (2-Step Verification on) | Sending, drafts, replies, bounces and the Sent-folder check. |
| `VERIFALIA_USERNAME`, `VERIFALIA_PASSWORD` | Secret · saved by the dashboard | none | a dedicated Verifalia user without two-factor login | The mailbox verifier. Nothing can be sent without a verifier. |
| `HUNTER_API_KEY` | Secret · saved by the dashboard | none | a real key (Hunter's public test key is ignored) | Second-opinion and fallback verifier, only within `HUNTER_DAILY_LIMIT`. |
| `ANTHROPIC_API_KEY` | Secret · saved by the dashboard | none | | Claude writes each pitch (paid; takes precedence over the free writers). |
| `GROQ_API_KEY`, `GEMINI_API_KEY` | Secret · saved by the dashboard | none | | Free AI pitch writers (Groq first when both are saved). |
| `GSC_SERVICE_ACCOUNT_JSON` | Secret · saved by the dashboard | none | a Google sign-in saved by **Connect Google** (`/google-connect`, type `authorized_user`: one consent covers every property the account can see), or the whole service-account JSON key | Search Console demand, URL Inspection, performance and sitemaps, and Google Analytics 4 (read-only scopes). Quickest setup: Connect Google (OPERATIONS.md). Service-account setup: in a Google Cloud project enable the Google Search Console API (and the Google Analytics Data API and Admin API for Analytics), create a service account with no project roles and a JSON key, then add the key's service account in Search Console → each property → Settings → Users and permissions (Restricted), and in Google Analytics → Admin → Property access management (Viewer). Steps: OPERATIONS.md, Connect Search Console, Bing and Google Analytics. Settings shows it done only once Google accepts the key; the summary says how many properties it can read and the alerts name the rest. |
| `BING_WEBMASTER_API_KEY` | Secret · saved by the dashboard | none | | Daily Bing URL submission. Setup: Bing Webmaster Tools → Add site → Import from Google Search Console (verifies every site at once), then Settings → API access → API key → Generate. Settings shows it done only once Bing's quota reads accept it; sites Bing does not know are named (`bing_site_missing`). |
| `WEBCLAW_API_KEY` | Secret · saved by the dashboard | none | | Preferred search provider; only our own search keywords are sent. |
| `BRAVE_SEARCH_API_KEY` | Secret · saved by the dashboard | none | | Last fallback search, when neither Webclaw nor DataForSEO can run one. |
| `LINKFORGE_AI_KEY` | Secret · by hand | none | | With `LINKFORGE_AI_BASE_URL` and `LINKFORGE_AI_MODEL`: any other OpenAI-compatible writer. All three are needed. |
| `SENDER_NAME` | ⚙ Settings or variable | none | a person's name | Signs every email. Required: without it the outreach stage does not run. |
| `SENDER_NAMES` | ⚙ Settings | none | one `domain = Name` per line | A sign-off per site; other sites use `SENDER_NAME`. |
| `SENDER_POSTAL_ADDRESS` | ⚙ Settings or secret | none | a P.O. box or registered mailbox service works | Required while `OUTREACH_MODE=send`: the postal footer CAN-SPAM expects in every commercial email. Without it nothing is sent automatically and no verification credit is spent (draft mode is not held). |
| `OUTREACH_MODE` | ⚙ Settings or variable | `draft` with Gmail connected, else `off` | `off`, `draft`, `send` | `send` emails hands-free; `draft` writes pitches into Gmail Drafts; `off` is research only. The variable is ignored once ⚙ Settings are saved; the brake that always wins is `OUTREACH_HOLD`. |
| `OUTREACH_HOLD` | Variable | not set | `YES` | Emergency brake: no pitch, follow-up, automatic answer, form message or verification credit; research, reply reading and link checks continue. |
| `CONTACT_PERMISSION` | Variable | not set (editorial) | `strict` | `strict`: every recipient also needs your recorded, scoped editorial permission (Acquire → permit), so cold pitches stop. Not set: a published editorial inbox that passes every recipient check (verified mailbox, publisher match, suppression, opt-out, owner holds, postal address) may get one pitch and one follow-up. |
| `JOURNO_REQUESTS` | Variable | not set (on) | `off` | `off` stops reading #journorequest posts and writing their answer drafts. |
| `CITE_FIRST` | Variable | not set (on) | `off` | `off` stops proposing "give first" citations and holding pitches for them; citations already live still open their pitch. |
| `OUTREACH_DAILY_LIMIT` | ⚙ Settings or variable | `12` | 0–100 | New emails a day (pitches and follow-ups together). The warm-up ramp starts at 5 a day, adds 2 a day, and starts again at 5 after a week without sending. |
| `REPLY_MODE` | ⚙ Settings | `send` | `off`, `draft`, `send` | `send` (default) answers by itself when every check passes: a plain yes, a neutral reply or a question answered by a checked AI answer that defers nothing, and a fee request (one polite no, then the conversation closes); anything else is a Gmail draft, verified each cycle to be in Gmail Drafts. `draft` writes every answer into Gmail Drafts; `off` only alerts you (and also stops the `EXCHANGE_REPLIES` answers). |
| `EMAIL_VERIFY_DAILY_LIMIT` | ⚙ Settings or variable | `25` once a Verifalia login is saved | 0–100 | Mailbox checks a day, never more than Verifalia's live free credits (unless paid credits are allowed). 0 turns verification and sending off, in ⚙ Settings or as a variable (the setup script's answer 0 included). |
| `EMAIL_VERIFICATION_ENABLED` | ⚙ Settings (derived from the daily limit) or variable | on once a Verifalia login is saved | `YES`, `NO` | The verification opt-in. The Settings form sets it from the daily limit; the setup script writes the variable. `NO` turns verification and sending off. |
| `HUNTER_DAILY_LIMIT` | ⚙ Settings | `0` | 0–50 | Hunter's own daily budget; 0 means Hunter is never called. |
| `VERIFALIA_QUALITY` | Variable | `Standard` | `Standard` (1 credit), `High` (2), `Extreme` (4) | Verifalia result quality; a higher one halves or quarters the daily checks. |
| `VERIFALIA_ALLOW_PAID` | Variable | not set: free credits only | `YES` | Lets send-time checks use purchased Verifalia credit packs. Screening never does. |
| `OUTREACH_DACH` | ⚙ Settings | `NO` | `YES`, `NO` | Germany, Austria and Switzerland need prior consent: held unless you opt in. |
| `OUTREACH_CATCH_ALL` | ⚙ Settings | `off` | `off`, `published` | Catch-all mail servers accept every address, so no checker can confirm the inbox and such publishers are retired. `published` emails the address a publisher lists on its own site at its own domain anyway, a few a day, and brings back publishers retired only for that ([RECIPIENT-SAFETY.md](RECIPIENT-SAFETY.md) rule 5). Any bounce pauses it for 30 days. |
| `OUTREACH_CATCH_ALL_DAILY` | ⚙ Settings | `3` | 1–10 | Catch-all emails a day, inside `OUTREACH_DAILY_LIMIT`. |
| `LINK_EXCHANGE` | ⚙ Settings | `abc_replies` | `abc_replies`, `abc`, `off` | **Retired** (Dec 2026 audit): link exchanges are no longer an acquisition strategy. Whatever this holds, no first pitch, contact-form message, follow-up or answer proposes a new exchange (no partner page is looked up), and fee or link-back requests are left to you. Google's spam policies count *excessive* link exchanges as a link scheme, and 59 proactive offers (Dec 2026) brought no acceptance. Offers made before the retirement are still tracked and honoured; `off` also stops that tracking. |
| `EXCHANGE_REPLIES` | ⚙ Settings | `draft` | `send`, `draft`, `off` | The confirmation of a yes to an offer made before link exchanges were retired: always a Gmail draft for you (`send` acts as `draft`); `off` writes none. |
| `EXCHANGE_PER_SITE_MONTH` | ⚙ Settings | `6` | 0–20 | Exchange offers per partner site per month (and 2 per partner page, fixed). |
| `LIST_UNSUBSCRIBE_HEADER` | ⚙ Settings | `off` | `off`, `on` | The bulk-mail header. Every email says in plain words that one reply stops all email either way. |
| `SATURDAY_SENDS` | ⚙ Settings | on | `NO` turns it off | Saturday 09:00–13:00 in the recipient's time zone is a send window. |
| `FORM_QUEUE_DAILY` | ⚙ Settings | `5` | 0–20 | Contact-form messages prepared a day for you to paste. |
| `FORM_QUEUE_BACKLOG` | ⚙ Settings | twice `FORM_QUEUE_DAILY` | 1–40 | The most prepared messages that may wait unpasted; none is prepared while that many wait. |
| `FOLLOWUP_DAYS` | Variable | `6` | 2–30 | Days after the first email before the one follow-up. |
| `FOLLOWUP_MAX_DAYS` | Variable | `21` | 1–90, and never less than `FOLLOWUP_DAYS` + 7 | No follow-up goes out later than this after the first email. |
| `DATAFORSEO_DAILY_USD` | Variable | `0.50` USD | 0 or more | Hard daily cap on DataForSEO spend (provider-reported cost ledger). The day's cap is also never more than a thirtieth of the balance read at the day's first check, so the balance cannot run out; 60% of each day's cap is kept for the competitor link gap (the best-yielding lookup) while it has a profile due, and page-demand lookups refresh each site every 14 days, at most 2 sites a cycle. |
| `DATAFORSEO_MONTHLY_USD` | Variable | `10` USD | 0 or more | Hard monthly cap on DataForSEO spend. |
| `PAID_DISCOVERY_BACKLOG_DAYS` | Variable | `7` | 0–60 | Backpressure (`scripts/autopilot/discovery-gate.mjs`): paid prospect search (DataForSEO SERP and Backlinks, Webclaw, Brave) is held while the sendable queue already holds this many days of sending at today's cap, and while hands-free sending is paused for a missing postal address. Free sources and traffic sizing still run. `0` turns the backlog rule off. |
| `WEBCLAW_MONTHLY_CREDITS` | Variable | `4000` | 0–500000 | Webclaw credits in any calendar month and in any 31 days in a row (so in any billing month, whatever day the plan renews), counted at 10 a search, paced per day at most at the steady rate; never more than the plan's own credits when the balance can be read. Under 10 (0 included) turns Webclaw off. |
| `BRAVE_MONTHLY_REQUESTS` | Variable | `900` | 0 or more | Brave requests a month, paced per day. |
| `AUTOPILOT_NEIGHBOR_PAGES` | Variable | `12` | 0–40 | Qualified pages mined for the link neighbourhood each cycle. |
| `AUTOPILOT_MIN_HOURS` | Variable | `5` hours | | When a cron backup slot starts a cycle outside the busy hours. |
| `AUTOPILOT_LINKGAP_CALLS` | Fixed (the workflow does not pass it) | `2` | 0–4 | Link-gap calls a cycle. Read by `run.mjs` for local runs and tests; changing it in production means adding it to the workflow. |
| `AUTOPILOT_DEADGAP_CALLS` | Fixed (the workflow does not pass it) | `1` | 0–4 | Dead-link gap calls a cycle: a competitor's links that point at a dead page (DataForSEO `is_broken`), each verified on the live page before it is pitched as a replacement. Same daily and monthly spend caps and discovery gate as the link gap. |
| `AUTOPILOT_SECOND_LOOK` | Fixed (the workflow does not pass it) | `60` | 0–200 | Second-look fetches a cycle, as above. |
| `AUTOPILOT_PREVERIFY` | Fixed (the workflow does not pass it) | `10` | 0–50 | Verification credits pre-verification may spend in one cycle, as above. |
| `AUTOPILOT_DRY_RUN` | Set by the workflow from the dry run input | off | `1` | Nothing is sent or committed, and no paid search or paid AI call is made (DataForSEO caps are 0, Brave and the AI writers are off) unless `DRY_RUN_PAID` is `YES`. |
| `DRY_RUN_PAID` | Fixed (the workflow does not pass it) | off | `YES` | Dry run only: lets a local dry run make the paid searches and AI calls a normal cycle makes. That spend is not recorded in any vault ledger. |
| `LINKFORGE_AI_WRITER` | Variable | on | `off` | Turns off the free and custom writers (Workers AI, Groq, Gemini, custom). A saved Anthropic key is still used. |
| `LINKFORGE_AI_ENDPOINT` | Variable (the `ai_endpoint` run input overrides it) | `https://backlink-command-center.pages.dev/api/ai/v1` | an https URL | The Workers AI writer endpoint, called with the run's GitHub identity token. |
| `LINKFORGE_CLOUDFLARE_MODEL`, `LINKFORGE_GROQ_MODEL`, `LINKFORGE_GEMINI_MODEL` | Variable | picked from the provider's live model list | a model id | Pins a model for that writer. |
| `LINKFORGE_AI_BASE_URL`, `LINKFORGE_AI_MODEL` | Variable | none | an https URL; a model id | The custom OpenAI-compatible writer, with `LINKFORGE_AI_KEY`. |
| `LINKFORGE_CLAUDE_MODEL` | Variable | `claude-opus-5-5` | a model id | The Claude model, when an Anthropic key is saved. |
| `LINKFORGE_ALERT_MENTION` | Variable | none | a GitHub login | @mentioned when an alert issue opens. |
| `LINKFORGE_REPO` | `wrangler.toml` | `douphealth/backlink-command-center` | owner/name | The only repository whose Autopilot workflow may call the dashboard's AI writer. |

## Guardrails

- **Recipients**: a literally published, first-party address (never a guessed or generated one), with a positive mailbox verification under 24 hours old before every first pitch, and before every follow-up unless our first email to that exact address was delivered (no bounce, opt-out or reply since). Catch-all and unknown never pass. Suppressions and opt-outs are honoured; one publisher (a domain, its parents and subdomains) is contacted at most once per 90 days; nobody is emailed twice; contact forms are never submitted automatically. The full list, with the code and tests behind each rule, is in `RECIPIENT-SAFETY.md`.
- **Spend**: DataForSEO stays within `DATAFORSEO_DAILY_USD` and `DATAFORSEO_MONTHLY_USD` and never spends more than a thirtieth of its balance in a day, with the provider-reported cost of every call in a ledger; an empty balance pauses paid search for that cycle only. Verifalia uses free credits only unless `VERIFALIA_ALLOW_PAID=YES`; Hunter is called only within its own daily budget (0 by default); Webclaw within `WEBCLAW_MONTHLY_CREDITS`; Autopilot stops at Webclaw's first HTTP 402 (no credits); Brave stays within `BRAVE_MONTHLY_REQUESTS`. Spending on the same DataForSEO account by other tools is measured and reported.
- **Deliverability**: plain-text mail, 15–45 s apart, the warm-up ramp, at most 2 first emails a day per pitched page, no bulk-mail header by default.
- **Honesty**: pitches state only facts from the crawled page; no email claims a link is already placed, invents traffic or authority figures, calls a 3-way partner site independent, or promises anything Autopilot cannot track. A backlink counts only when the link is found on the live page. No fee is ever paid or agreed by Autopilot: the first fee request in a conversation gets the owner's standing no-fee 3-way answer (`EXCHANGE_REPLIES=send`, the default: it goes out by itself under the automatic-answer gates while proactive exchange offers are on, `LINK_EXCHANGE=abc`, opt-in; with `LINK_EXCHANGE=abc_replies`, the default, it is a Gmail draft for you to review, and no first pitch, contact-form message or follow-up offers a return link); a second fee request, one in a conversation you answered or settled yourself, one whose publisher rules out swaps, one with no related page to offer, and every other paid offer go to you.
- **Privacy**: the public summary, the run logs, the workflow inputs and the alert issues carry counts only: no prospect addresses, domains, page URLs or names. The summary is checked for email addresses twice before it is published. See `SECURITY.md`.

## What needs the owner

Autopilot does the rest by itself. These need you:

- **Accounts and keys**: the GitHub control token (renewed yearly; it expires after 366 days), a Gmail app password, a Verifalia user, and optionally DataForSEO, Search Console, Bing, Webclaw, Brave, Hunter and AI keys. How to rotate each is in `OPERATIONS.md`.
- **Decisions in replies**: a publisher who said yes with a condition (a fee, a guest post, a link back from a site we did not offer). Autopilot never agrees to terms by itself.
- **Sending drafts**: answers in Gmail Drafts (with `REPLY_MODE=draft`) and every pitch in `draft` mode.
- **Contact forms**: pasting the prepared messages, which Autopilot never submits.
- **Return links**: placing the link you promised in a 3-way exchange, on the page of your other site that the card names.
- **Funding**: DataForSEO top-ups within the caps, a Webclaw key (and its plan), a Brave key, a larger verification budget, paid Verifalia credits (`VERIFALIA_ALLOW_PAID`), Hunter's budget, and emailing DACH publishers (`OUTREACH_DACH`) are your decisions.
- **Your sites**: fixing a failing site or unindexable pages, and listing each site's best tools, data and guides under `assets` in `functions/_lib/sites.js`.
- **Alerts**: each `linkforge-alert` GitHub issue says what to do (OPERATIONS.md, "Alerts").

## How "best URL" is decided

`promotion = 0.55 × linkability + 0.45 × demand` (linkability alone when there is no demand data), plus a bonus for flagship assets and under-linked pages.

- **Linkability:** page type (tool, methodology, data, comparison, guide), depth, structure, tables, embedded tools and quizzes, authoritative citations, rich schema, freshness. Thin pages are penalised, and templated siblings (such as `/compare/x-vs-y`) are capped at two per template.
- **Demand:** Search Console impressions with a striking-distance bonus (positions 4–20), or DataForSEO estimated traffic and keyword counts.

Only link-worthy pages are pitched (`scripts/autopilot/assets.mjs`): flagship pages (`assets` in `functions/_lib/sites.js`), free tools, original methods or data, and in-depth guides. Pages Google cannot index as themselves are never promoted or pitched until fixed.

A page is pitched only where it belongs (`scripts/autopilot/topical.mjs`): the core of its title must be what the editor's page is about (a core word in their title, matched section or URL, and most of the core in their article). A site's lead page may also go to a page about the site's whole topic, as an extra resource. Where nothing we have fits, no email is sent: the prospect waits, at no verification credit. The same test picks the partner page of a 3-way offer, in both directions (the partner page's subject is in their article, and their subject is on the partner page), so a return link is only ever offered from a page that could genuinely cite theirs; with no such page the pitch goes out without an offer.

Publishers that sell what a pitch asks for are not pitched (`placementSeller` in `scripts/autopilot/prospect.mjs`): a page whose own site links to a sponsored-post, guest-post, write-for-us or link-insertion page, offers paid placements in its text, or is a directory with a "submit your tool" process. Product companies (a demo, sales or pricing navigation) are skipped as before. A publisher that answers any of our sites with a price is not pitched for another. Prospects queued earlier are screened the same way when their page is re-read just before sending.

## One Cloudflare deployment

The dashboard is a Git-connected Cloudflare Pages project. Autopilot runs in GitHub Actions and publishes by committing data only (`[CF-Pages-Skip]`: Pages rebuilds for code changes only); the dashboard reads the published data from GitHub's copy on `main`, falling back to the deployed copy. There is no D1 database, Access application, Worker, server or administrator password to set up.

- **Pages build settings**: production branch `main`, framework None, root `/`, build command `npm run build`, output directory `public`.
- **`wrangler.toml`** at the repository root is the Pages project's own configuration and the source of truth for its bindings and plain variables: the Workers AI binding (`AI`) for the free pitch writer, and `LINKFORGE_REPO`. Bindings and variables can no longer be edited in the Cloudflare dashboard once it is deployed. Never add a `wrangler.jsonc` (CI checks that none exists).
- **Functions**: `functions/api/[[path]].js` answers every `/api/*` route with JSON, never the HTML page (`public/_routes.json` limits Functions to `/api/*`). `functions/api/ai/v1/` is the AI writer.
- **Check a deployment**: `/api/setup` returns JSON with `mode: browser_workspace`. `/api/ai/v1/models` without a token answers 401 with `service.ai_bound: true` when the Workers AI binding is in place.
- **The earlier Worker was removed**: the single-Worker + D1 backend was never deployed from this repository and was removed in December 2026. If a `linkforge-command-center` Worker or a `linkforge-db` D1 database exists in your Cloudflare account from a manual deploy, delete both under Workers & Pages: that Worker's hourly cron had its own DataForSEO path outside Autopilot's caps.

The legacy manual tracker under "Legacy tools" stores its records in that browser's IndexedDB, tied to the browser profile and the Pages hostname. Export a backup before clearing site data or moving to another domain.

## Development

```bash
npm ci
npm test                # Pages Functions, the workflows' shape, the dashboard and the engine (network, SMTP and IMAP are faked); about a minute
npm run build           # Pages assets plus syntax checks
npm run autopilot:dry   # a whole cycle locally: nothing is sent, and only .autopilot-cache is written
python3 -m unittest discover -s tests/gsc -p 'test_*.py'   # the standalone Python GSC script
```

The engine is `scripts/autopilot/`:

- Orchestration: `run` (the cycle and the public summary), `waker` (when the next cycle starts), `setup` (terminal setup), `notify` (alert issues).
- Pages and ranking: `crawl`, `score`, `assets`, `indexation`, `demand`, `searchconsole`, `bing`, `google` (one Google API session per cycle), `analytics` (Google Analytics 4, read only), `backlinks` (the persistent backlink ledger), `citation` (citation-readiness and monetization signals read from crawled pages), `impact` (observed before/after for each won link; not proof of cause), `html-blocks`, `article`, `util`.
- Discovery: `prospect`, `deepdive`, `hn`, `search`, `dataforseo`, `serp-unwrap`, `broken`, `learn` (its prospect score orders the queue: a hand-weighted heuristic, not a calibrated probability of a link).
- Recipients and mail: `recipient-policy`, `outreach`, `mail`, `pitch`, `replies`, `forms`, `exchange`, `rebuild`.
- Outcomes: `cohorts` (per unique contacted publisher: matured cohorts, rates with 95% intervals, earned vs qualified vs preexisting links, the exchange diagnosis; counts only).
- Link restoration: `restoration` (one cause per lost or weakened link; a failing page of ours is proposed as *confirmed* only after repeated checks over time, so one transient error never asks for a fix; suggested 301s for our pages and draft-only requests to publishers; nothing is sent and no site is changed).
- Vault formats: v1 and v2 (one sealed box) and v3 (chunked, opt-in with `LINKFORGE_VAULT_FORMAT=v3`; see OPERATIONS → Repository growth). The waker falls back to its keep-alive while sending waits for the owner.
- Public summary gate: `public-guard` (the summary's top-level keys are an explicit allowlist; any address, credential-shaped token, high-entropy string or URL on a host that is not ours is withheld before the file is written; `public_guard` publishes only counts of what it removed).
- Partnerships: `partnership` (draft-only editorial proposals and the pilot; nothing is sent, no link is asked in return, link exchanges stay retired).
- Outcome learning: `verified-outcomes` (verified editorial acquisitions per publisher, earliest real first contact, 21-day maturity, shrunk toward the pooled rate; allocation moves only after at least 5 verified wins and 20 matured publishers in a group: replies alone never do).
- Index guard: `index-guard` (from Search Console URL Inspection verdicts: a page Google crawled and chose not to index is not pitched; a site with under 10% of 30+ recent verdicts indexed has its pitches wait, with the `site_not_indexed` action alert). Free sources that read 100+ pages in 7 days for under 1% addresses (second look, link neighbourhood) run a 25% probe budget (`health.mjs` `sourceBudget`).
- Journalist requests: `journo` (reads the newest public Bluesky #journorequest posts each cycle, keeps those asking for an expert on one of your sites' beats, and writes one Gmail draft per match with the brief, the journalist's contact, your best page to cite and an answer outline; nothing is sent, and the `journo_requests` action emails you through a GitHub issue).
- Give first: `cite-first` picks, for a publisher about to be pitched, an article of ours on *another* of our sites that covers the same subject, asks the owner to cite their page there (dashboard: Citations to add), holds that pitch up to 10 days, verifies the link on our page each cycle, and then sends the pitch opening with "my article … already links to your article". Unconditional: nothing is asked or offered in return.
- Topical relevance: `relevance` reads the editor's page seconds before a first pitch and rejects it when their readers would not use our page: a page that shares no subject word with ours, a business or institution page (finance, law, medical, a parish) about something else, or a model verdict of "no" (strict, the page text quoted as untrusted data). A "yes" is kept on the record and not asked again; with no model available the rules alone decide.
- Small web: `smallweb` reads the next slice of Kagi's public list of about 46,000 personal blogs (github.com/kagisearch/smallweb) each cycle, at most 300 feeds, and passes on a recent post whose own title is about one of our pitchable pages, one per blog, to the shared admission and qualification path. Hobby bloggers rarely answer with a price. `SMALLWEB=off` turns it off.
- Fee askers: `fee-askers` remembers every publisher whose reply asked for money, and the agency inbox that answered for it when that is a third party. Neither is pitched again, nor any site whose contact address or page names that agency (checked at qualification and again before a pitch leaves).
- Placement reminders: `outreach` writes once, in the same thread, to an editor who said a plain yes but whose page still has no link to us 10 to 45 days later (their page is read first), and `learn` orders the send queue by how each kind of prospect has answered us (link-gap pages up, unanswered kinds down) after 15 pitches of that kind.
- State and control: `vault`, `owner-actions`, `unpublished` (live cycles that never published), `health`.

The Pages Functions and shared configuration are in `functions/` (`_lib/sites.js`, `_lib/ai-writer.js`, `_lib/actions-oidc.js`, `_lib/gsc.js` with `_lib/db.js`), the dashboard in `public/` (`autopilot-view.js`, `github-control.js`, `sealed-box.js`, `app.js`), and the workflows in `.github/workflows/` (`autopilot.yml`, `autopilot-waker.yml`, `ci.yml`).
