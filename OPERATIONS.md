# Operations: the Autopilot runbook

How to run LinkForge Autopilot day to day, keep its keys working, and recover when something goes wrong. What the system is and every setting are in [`README.md`](README.md); who may be emailed is in [`RECIPIENT-SAFETY.md`](RECIPIENT-SAFETY.md); the threat model is in [`SECURITY.md`](SECURITY.md).

## Daily use from a phone

1. Open `https://backlink-command-center.pages.dev`. It opens on **Today**.
2. Read the status hero. "Working on its own" or "Running a cycle now" needs nothing. "Stopped" means nobody pressed ▶ Run since the last ■ Stop. "The last run failed" and "No cycle for N hours" are covered under "Recovering from a failed cycle" below.
3. Work down **Your to-do**, most important first. Each card has its buttons:
   - **A publisher said yes, with a condition**: read the quoted reply, answer in Gmail ("Open in Gmail", or "Open the draft" when Autopilot drafted one), then **Mark handled**.
   - **A reply waits for your answer**: check the drafted answer ("Open the draft"), send it from Gmail, then **Mark handled**.
   - **Add your return link**: "Copy HTML & open your page" copies the link to their article and opens the page of your other site that must carry it. Paste it into the body text, publish, then tap **I placed it**. The next cycle checks that page first and the card says whether the link was found.
   - **Contact-form messages to paste** (optional): "Copy message & open form", paste and send it yourself, then **Mark sent**, or **Skip** it.
   - **Alerts and setup**: each card says what to do and opens the right Settings field, Sites, Indexation, the run log or the alert's GitHub issue.
4. On **Prospects & links**, **Never contact** stops every contact with a publisher for good. On **Sites**, **❚❚ Pause** holds all outreach for one site; **▶ Resume** lifts it.

A phone needs the GitHub control token once (⚙ Settings, step 1) for any button to work, and the vault key once (Unlock) to see names, replies and form messages. To move the vault key, open Prospects & links on a device that has it, press **Copy vault key**, and paste it into Unlock on the phone, or open `https://backlink-command-center.pages.dev/#key=YOUR_KEY` there once (the part after `#` never reaches a server, and the page removes it from the address bar).

GitHub emails you about alerts: every alert that needs you opens one issue labelled `linkforge-alert` (see "Alerts" below). Keep GitHub notifications on for this repository; the optional variable `LINKFORGE_ALERT_MENTION` adds an @mention of that login when an issue opens.

## ▶ Run, ■ Stop and the brakes

- If the last cycle lacked a sender address, the stopped dashboard offers a one-time email footer field on a connected device. Enter the complete postal address and press **Run now**. The browser encrypts it for the repository secret before enabling the schedule. Leaving it blank still starts research and link checks. Outbound mail waits for all delivery checks. A scheduled cycle or a dispatch receipt alone does not confirm an email or a link.
- Run checks the send-window scheduler and re-enables it if disabled. A lost dispatch response never triggers a blind second request. Look for an active run or a fresh result before retrying. GitHub still applies the ten-minute duplicate guard.
- First pitches and verification rotate sites within 10% of each score-band leader. Due follow-ups and usable mailbox proofs keep their priority. The cycle skips extra verification wakes and prescreening while the postal address is missing. Editorial acceptance, draft replies and manual-only contact forms remain separate from automatic pitches.
- **▶ Run now** switches the Autopilot workflow back on (if it was stopped) and starts a cycle, carrying every one-tap action this device kept. It is the only control that switches Autopilot on. Saving Settings, creating a vault key and one-tap actions only start a cycle while Autopilot is already on.
- **■ Stop** disables `.github/workflows/autopilot.yml` and cancels every run that has not finished, twice over a few seconds, because a run waiting in the concurrency group starts the moment the cycle ahead of it is cancelled. If GitHub refuses a cancel or does not list the runs, the dashboard says so and keeps ■ Stop pressable: press it again until it reports Autopilot stopped. If GitHub limits the token's requests, fails with a server error or cannot be reached, the error links to GitHub's own Actions page, which works without API quota: ⋯ → Disable workflow there, then cancel the running run. A run that starts anyway sees the workflow disabled and does nothing. While stopped, the cron backup cannot run, the waker ends its chain the next time it tries to start a cycle, and the dashboard never starts a catch-up run. One-tap actions tapped meanwhile are kept on the device (up to 30 days) and in its slot on GitHub, and go out with the next ▶ Run.
- **Stopping from GitHub**: Actions → LinkForge Autopilot → ⋯ → Disable workflow stops the schedule the same way, but does not cancel runs already in flight; cancel those on the same page. Enable workflow there, or ▶ Run, turns it back on.
- **The emergency brake, `OUTREACH_HOLD=YES`** (GitHub → Settings → Secrets and variables → Actions → Variables): cycles keep running (research, reply reading, opt-outs, link checks), but nothing goes out: no pitch, follow-up, automatic answer, contact-form message or verification credit. It wins over ⚙ Settings. Delete the variable to send again. Gmail may still retry a message it had already accepted.
- **Outreach mode `off` or `draft`** (⚙ Settings): `off` is research only; `draft` writes every pitch into Gmail Drafts for you to send. Setting the `OUTREACH_MODE` repository variable does nothing once ⚙ Settings have been saved: use the Settings form, or the brake.
- **Pausing one site** (Sites tab): that site gets no pitch, follow-up, form message, automatic answer, verification credit, paid search or 3-way partner role; its replies and opt-outs are still read.

## The scheduling chain

1. The **send-window waker** (`.github/workflows/autopilot-waker.yml`) is started by every successful Autopilot run on `main` that was not itself started by the waker, and by the waker itself. It waits, re-planning every 10 minutes from the newest published results, then starts one Autopilot cycle and its own successor. It hands over to a successor after 4.5 hours, before its job limit. There is always exactly one waker chain; a second one waits as "pending" and replaces the chain only if the chain dies.
2. The **Autopilot workflow** (`.github/workflows/autopilot.yml`) runs three jobs: `autopilot` (the cycle, read-only token), `publish` (the only job that may write: it re-checks the two files and commits them as `autopilot: <time> cycle`), and `alert` (opens, updates and closes the alert issues).
3. The commit is data only and starts with `[CF-Pages-Skip]`, so **Cloudflare Pages does not rebuild** for it (Dec 2026: code deploys happen only for code changes). The dashboard reads `autopilot.json` and `vault.json` from GitHub's copy on `main` (public contents API, unauthenticated, revalidated, so an unchanged file is a 304), as soon as the commit lands; the Today brief says "read from GitHub". If GitHub does not answer or is rate-limited, it reads the copy deployed with the code and says it may lag. Rollback: remove `[CF-Pages-Skip] ` from the commit message in `.github/workflows/autopilot.yml` (every cycle redeploys Pages again; the dashboard keeps working either way).
4. The **cron backup** (three slots an hour) starts a cycle when the waker has not: after `AUTOPILOT_MIN_HOURS` (default 5) hours, or 2 hours during the busy hours (weekdays 07–21 UTC, Saturdays 07–18 UTC).

**Restarting a dead waker chain.** Actions → LinkForge Send-Window Waker should show one run in progress almost all the time. If none is running or pending, the next successful cron-started cycle restarts it by itself. To restart it at once:

```bash
gh workflow run autopilot-waker.yml --ref main
```

or Actions → LinkForge Send-Window Waker → Run workflow (leave "after" empty). A waker started while Autopilot is stopped ends its chain as soon as it tries to start a cycle.

## Recovering from a failed cycle

- **"The last run failed"** (hero, with "Open the run log"): the failed run published nothing, so the dashboard still shows the previous cycle. The next cycle (waker or cron) simply runs again. Any email the failed run sent before it stopped is found in Gmail's Sent folder by the next cycle and recorded, so nobody is emailed twice. Look at the failed step in the log; a stage that keeps failing also raises `stage_<name>`.
- **"No cycle for N hours"**: GitHub skipped the schedule and the waker chain is dead, or Autopilot was disabled on GitHub. Press ▶ Run now, then restart the waker if Actions shows none running.
- **The privacy guard failed** (`public_guard_failed`): the cycle's results contained an email address or an unsealed vault, so nothing was uploaded or committed. Its "Guard against leaking private data" step names the check. The next cycle tries again; the issue closes by itself after 2 clean cycles.
- **The publish job could not push** after 3 rebase attempts: that cycle's results are lost, and the next cycle repeats the work. A warning "The state file on main changed while this cycle ran" means another commit changed the vault meanwhile; the cycle's own state is kept, and the next Sent-folder check restores any send record the other change held.
- **A stage ran out of time**: stages that only read have their own time budget and say "stopped at its time budget; continues next cycle". Nothing needs doing.
- **A credential was rejected** (`gmail_rejected`, `dataforseo_rejected`, `webclaw_rejected`, `verifier_rejected`, `verifier_permission`, `gmail_send_blocked`): re-enter it under ⚙ Settings and press Save & run now. The stage's own alert says which.
- **A manual dry run** (Actions → LinkForge Autopilot → Run workflow → dry run) sends and commits nothing, uses no verification credit and, by default, makes no paid call: the DataForSEO caps are 0 (only the free account check runs), Brave and the AI writers are off. Its vault is never saved, so any spend it made would be missing from the cost ledger later cycles check their caps against; that is why paid calls are off. A local dry run can opt in with `DRY_RUN_PAID=YES` (the workflow never passes it); that spend then shows up as spending outside Autopilot (`dataforseo_external` from 1 USD in 7 days). A dry run never searches with Webclaw: it only checks the key with the free balance read and logs the result (`webclaw: dry run key check: …`). A live (not dry) run started on any branch but `main` does nothing: only `main`'s vault holds the owner's pauses and Never-contact marks.

## Keys and tokens

### The GitHub control token

The production dashboard automatically restores the saved connection in the same browser profile before displaying Run. An older local storage token migrates to the encrypted device store on first load. The migration makes no request to GitHub. On a new browser, a private window, a preview URL or after clearing all site data, return to the connected profile at https://backlink-command-center.pages.dev/ or authorize the new profile. Forget token clears the connection. Revoke a lost device’s token on GitHub.

A fine-grained personal access token for this repository only, with **Actions** and **Secrets** read and write (the dashboard's "Create control token" link pre-fills both and a 366-day expiry). Each device keeps its own copy in the browser. Autopilot keeps running without it; only the dashboard's buttons and Settings need it.

- **Renew** before it expires (GitHub emails a reminder): Settings → Developer settings → Fine-grained tokens → the token → Regenerate, then paste the new value under ⚙ Settings, step 1 → Replace token, on every device. An expired token shows "GitHub rejected the token (expired or mistyped)" and a to-do card "Your GitHub control token needs a fix".
- **Rotate or revoke**: create a new token, paste it on each device you keep, press **Forget token** on any device you no longer trust, then delete the old token on GitHub.
- **Check it**: ⚙ Settings, step 1 → Check again tests both permissions without changing anything.

### The vault key (`LINKFORGE_DATA_KEY`)

The key that seals `public/data/vault.json`, where every prospect, address and conversation lives. It is a repository secret and is kept in each unlocked browser; the setup script also saved a copy to `.linkforge/autopilot-unlock-key.txt` on the computer that ran it.

- **Lost on a device**: on a device with your GitHub control token the dashboard unlocks by itself (Unlock automatically; see `SECURITY.md`), and **Copy vault key** then gives you the text for a password manager. Otherwise copy it from another device (Copy vault key) or from `.linkforge/autopilot-unlock-key.txt`.
- **Lost everywhere except GitHub** (the secret still works, but no device or file has the text): Prospects & links → **New key, keep my data**. It saves a new key in this browser and as `LINKFORGE_DATA_KEY_NEXT` on GitHub; the next run opens the vault with the old key and re-seals it with the new one. Nothing is lost and sending carries on. The browser unlocks once that run has published; then press **Copy vault key** and store it in your password manager.
- **The secret on GitHub was overwritten** (`vault_locked`, while a device still opens the published vault): that device's to-do card offers **Save this device's vault key to GitHub**. Otherwise restore the old value under GitHub → Settings → Secrets and variables → Actions.
- **Lost everywhere, GitHub's secret included** (`vault_locked`): Prospects & links → **Create a new vault key**. It saves a new key and `LINKFORGE_VAULT_RESET_AT` on GitHub and in this browser. The next cycle cannot open the old vault, sees it was sealed before that time, and starts a fresh, empty vault. A fresh vault knows nobody who was emailed or opted out, so it sends nothing (no pitch, follow-up, automatic answer or verification credit) until Gmail's Sent folder (400 days, at least 90 read in full) and All Mail have been read back to restore contacted publishers, bounces and opt-outs (`mailbox_rebuild_pending`, an action if the mailbox cannot be read or it takes 2 days or more). The prospect list itself starts again from discovery.
- **Rotating it while you still have it** (for example after it was exposed): there is no button for this. Re-seal the vault with a new key from a checkout of `main`:
  1. ■ Stop Autopilot and wait until no run is in progress, then `git pull`.
  2. Re-seal with the new key (at least 16 characters; the keys are read from the terminal, not typed into the command):

     ```bash
     read -rs -p 'Old vault key: ' OLD_KEY; echo; read -rs -p 'New vault key: ' NEW_KEY; echo
     OLD_KEY="$OLD_KEY" NEW_KEY="$NEW_KEY" node --input-type=module -e "
     import {readFileSync,writeFileSync} from 'node:fs';
     import {open,sealJson} from './scripts/autopilot/vault.mjs';
     const f='public/data/vault.json',state=await open(JSON.parse(readFileSync(f,'utf8')),process.env.OLD_KEY);
     writeFileSync(f,JSON.stringify(await sealJson(JSON.stringify(state),process.env.NEW_KEY))+'\n');
     console.log('Re-sealed with the new key.');"
     ```

  3. Save the new key as the `LINKFORGE_DATA_KEY` secret (`gh secret set LINKFORGE_DATA_KEY`, which reads it from the terminal), commit and push `public/data/vault.json`, paste the new key into Unlock on every device, then ▶ Run.
  4. One-tap actions a device kept from before are keyed with the old key and are rejected by the next cycle: tap them again. Every older vault version in the git history can still be opened with the old key, so re-sealing protects only what is written from now on.

### Provider credentials

- **Gmail app password**: Google Account → Security → App passwords (2-Step Verification must be on), then ⚙ Settings → Gmail app password. Revoking the old one there stops it at once. IMAP must stay on, with the Sent Mail and All Mail folders visible to IMAP.
- **Verifalia**: the free plan gives 25 credits a day, and a Standard check costs 1 credit, so 25 checks a day. Use a dedicated user without two-factor login that may view the credit balance and submit validations. Paid credit packs are used only with `VERIFALIA_ALLOW_PAID=YES`.
- **DataForSEO**: top up at app.dataforseo.com (Billing) when `dataforseo_funds` or `dataforseo_low` says so. Spend stays within `DATAFORSEO_DAILY_USD` and `DATAFORSEO_MONTHLY_USD` whatever the balance, and a day never takes more than a thirtieth of the balance, so it cannot run out; the competitor link gap gets 60% of each day's cap first. Give Autopilot its own account if `dataforseo_external` shows another tool spending from it. Since 2026-12 the caps are enforced conservatively: each call (and each retry) first needs room for its *worst case* (the highest recent real charge for that kind, ×1.25), not its average; spending another tool made from the same account in the period counts against the caps; and a call that got no answer is booked at its worst case (it may have been billed) and, after two such calls, the run makes no more paid calls.
- **Webclaw**: before the first key is saved, read the Acceptable Use and Prohibited Conduct sections of Webclaw's Terms (webclaw.io/terms) and confirm nothing bars automated web searches for link prospecting; if they do, do not save a key. Create the API key in the Webclaw dashboard (webclaw.io/dashboard) and save it under ⚙ Settings → Webclaw API key, never anywhere else; a pasted `Bearer ` prefix is removed, and the field refuses the vault key or a GitHub token pasted by mistake (the engine never sends either to Webclaw). If a key is ever exposed, replace it in Webclaw. Check there that the plan includes search and that no automatic top-up or overage is on; with fewer than 4,000 credits a month, set the repository variable `WEBCLAW_MONTHLY_CREDITS` to at most the plan's figure. The cap holds over any 31 days in a row as well as each calendar month, so it also holds over each billing month, whatever day the plan renews, and the daily pacing never goes above the steady rate (the cap over the days in the month), so days without Webclaw are given up rather than spent at the month's end. A value under 10 (0 included) turns Webclaw off without deleting the key.
- **Everything else** (Hunter, Brave, Search Console, Bing, Groq, Gemini, Anthropic): save the new value under ⚙ Settings; an empty field keeps the saved one. Secrets cannot be read back, from GitHub or the dashboard.

## Connect Search Console, Bing and Google Analytics

All three are optional and free. Autopilot only reads from Google (the read-only Search Console and Analytics scopes) and only submits URLs to Bing. Settings marks each one done only once it really works, and the alerts `gsc_rejected`, `gsc_api_disabled`, `gsc_no_access` and `bing_site_missing` name what is missing.

**Search Console and Google Analytics, the quick way: Connect Google** (one sign-in serves both, for every property your Google account can see; nothing to add per property):

1. While signed in with the Google account that owns your Search Console properties, create a project in the Google Cloud console and enable **Google Search Console API**, **Google Analytics Data API** and **Google Analytics Admin API**.
2. Google Auth Platform → Get started: any app name, your email, audience **External**. Then Audience → **Publish app** ("In production"). In "Testing", Google ends the sign-in after 7 days.
3. Clients → Create client → **Web application** → Authorized redirect URIs: `https://backlink-command-center.pages.dev/google-connect` (the dashboard's own address + `/google-connect`).
4. Dashboard → ⚙ Settings → the Google field's **Connect Google** link (or open `/google-connect`). Paste the Client ID and Client secret → Sign in with Google → Google says it has not verified the app (it is your own): Advanced → Go to the app → tick both read-only checkboxes.
5. The page saves the sign-in as the `GSC_SERVICE_ACCOUNT_JSON` secret (`type: authorized_user`, sealed with the repository's public key) and shows which of the 21 sites have a Search Console property and how many GA4 properties the account sees. The OAuth flow runs only in your browser; nothing passes through Cloudflare. Revoke it any time under Google Account → Third-party connections (the next cycle then reports `gsc_rejected`).

**Or with a service account** (one service account serves both; each property must be shared with it):

1. Google Cloud console (console.cloud.google.com) → create or select a project → APIs & Services → Library → enable **Google Search Console API**; for Analytics also **Google Analytics Data API** and **Google Analytics Admin API**.
2. IAM & Admin → Service accounts → Create. Grant it no project roles.
3. Open the account → Keys → Add key → JSON, and download the file.
4. Search Console → each of the 21 properties (the Domain property if you have one) → Settings → **Users and permissions** → Add user → the service account's address from the key file, permission **Restricted**. If `gsc_no_access` later says Google refused requests for a property, raise that one to Full.
5. Google Analytics → Admin → Property access management → + Add users → the same address, role **Viewer**; leave **No Revenue Metrics** unchecked if you want revenue counted in the vault (it is never published). For click-outs, keep Enhanced measurement → Outbound clicks on in each web stream.
6. Dashboard → ⚙ Settings → paste the whole JSON file into the Search Console field → Save & run now. The next cycle reports how many of the 21 properties it can read (`capabilities.search_console`) and how many sites Analytics tracks (`capabilities.analytics`).

**Bing Webmaster Tools**:

1. bing.com/webmasters → Add site → **Import** from Google Search Console (verifies every site at once), or add each `https://` address.
2. Settings → API access → API key → Generate.
3. Paste it into ⚙ Settings → Save & run now. The next day's cycle reads each site's quota; sites Bing does not know are named in `bing_site_missing`.

## Link restoration proposals

`scripts/autopilot/restoration.mjs` gives every problem in the backlink ledger one cause and turns the fixable ones into proposals on Backlinks (unlocked): **Restoration proposals**. Nothing is sent and no site is changed.

- **Your page fails** (404/410, 5xx, noindex, redirect off your sites, loop) or reaches a healthy page through a temporary redirect: one proposal per page of yours, with the links it affects. For a missing page it suggests a 301 to the healthy page of the same site whose URL, title and H1 best match the old URL, its last title and the anchors publishers used; it suggests nothing when no page matches confidently (a 301 to an unrelated page counts as a soft 404). Apply it in your redirect plugin, or restore the page.
- **The publisher removed the link, or moved the page without it**: one proposal per publisher page, with a short draft asking whether it went missing by mistake. No draft for a paused site, a publisher you skipped, an opt-out, an unknown contact, or while your own page still fails (fix that first). Acquired links (outreach, won elsewhere) rank above preexisting ones.
- **Recorded only**: a page gone for a week, a link made nofollow/sponsored/ugc or moved to boilerplate, a source page noindexed or canonicalized elsewhere (the publisher's editorial choice: never ask for a followed link), and links from retired exchanges.
- **Not yet confirmed** (missing, unverifiable): the ledger re-checks them; nothing is proposed.
- **A noindexed page of yours** is live for its readers: the proposal asks whether the noindex is intended and never suggests a 301.
- **Exact patch** (confirmed proposals with a confident replacement): the row's *Exact rule, check and rollback* holds the Redirection-plugin CSV line, the `.htaccess` and nginx lines, the backup step, a `curl` check (expect `301` to the new page, then `200`) and how to delete the rule. Nothing is applied for you. Target paths come from publishers' links, so a path with any character outside a strict safe set gets no patch (write that rule by hand).
- A proposal closes as **resolved** only when a check sees the link live again or your page healthy; one that ages out (180 days) closes as **expired**. The public summary carries counts only (`restoration`).

## Reading the backlink and outcome counts

- **Units.** In `backlinks`, every count is of link records (one page linking to one page of ours) unless it is named `*_domains` (referring domains) or `*_pages` (distinct pages of ours). `broken_targets` counts links to failing pages of ours and `broken_target_pages` the pages; one page can carry many links, so they differ.
- **Canonicals.** A link counts as degraded for a canonical elsewhere only when the publisher's page names another page; scheme, `www.`, a trailing slash, the query and the fragment never do (until Dec 2026 an `http` page or a www/non-www pair counted, which made 26 of 37 live links read as degraded). For a genuine one, the canonical page is read (at most 10 a cycle, every 30 days): when it carries the same link, the link is `canonical_consolidated`, not degraded.
- **`publisher_outcomes`** counts each contacted publisher once, in its best outcome. Rates are on publishers 21+ days past the first pitch, with 95% intervals, and `exploratory` stays true below 30 matured publishers or while nothing is won: read them as associations, not causes. Links split into earned editorial, earned but qualified (nofollow, ugc, sponsored: not ranking equity), preexisting, and exchange. Cost is DataForSEO spend per earned editorial referring domain (null with none).
- **`exchange_diagnosis`** compares matured publishers that got a 3-way exchange offer with those that did not, and splits the offers by channel, status and relevance score. Exchanges stay retired whatever it shows.
- **Search footprints** are ranked by ready prospects found per search and, once 20+ publishers from a footprint were contacted, by what they answered (held within 0.5–2×), so a footprint that finds sendable addresses nobody answers is not scaled.
- **The prospect score is a heuristic.** `linkLikelihood` (0–100) orders the queue and the verification credits; its weights were set by judgment, not fitted. Against outcomes it cannot yet be calibrated: few replies, no earned link, only prospects it already chose (selection bias), and recent pitches still unanswered (censoring). Read it as a priority, never as the chance of a link.
- **Restoration confirmation.** A failing page of ours is a *confirmed* proposal only after repeated checks over time (a server error: 3 checks over 48 h; a 404, 410 or similar: 2 checks over 20 h; a redirect away is confirmed at once). Until then the proposal says it is being re-checked and keeps each check's time, status and issue as evidence (`restoration.open_ours_confirmed` counts the confirmed ones).
- **`public_guard`** says what the public summary's last gate removed this cycle: unlisted top-level keys dropped, values withheld (an address, a credential-shaped or high-entropy token, a URL on a host that is not one of our sites), by kind. Normally all zero; anything else is also in the run log, and the code that produced it needs fixing, not the allowlist widening by reflex.

## Partnership proposals (draft-only pilot)

`scripts/autopilot/partnership.mjs` plans editorial proposals for qualified publishers not yet contacted, each resting on a benefit to the publisher alone: a dead citation on their page to replace, an existing unlinked mention, a free tool or original data for their readers, an alternative to a resource they already cite, or a resource-list addition. It never sends, never drafts in Gmail and never promises anything; the proposals and their drafts are in the sealed vault and on Prospects (**Partnership proposals**).

- **Policy** (Google's link spam policies): no link is asked in return and no offer depends on another link; link exchanges stay retired (`exchange.retired`), and legacy obligations stay visible under Exchanges for the owner, never auto-fulfilled. A compensated link (money, goods, services, a placement) needs `rel="sponsored"` or `nofollow`, with disclosure, and is never counted as earned (`qualifyLink`). Never route links through a third site to hide reciprocity.
- **Who is proposed**: topical fit, our page's quality and indexability, the publisher's benefit, how much stored evidence backs it, and effort (a contact form costs more); below 55 of 100 is not proposed. Paused sites, held or suppressed publishers, anyone contacted or with an engine draft waiting, fee requests and exchanges, stale pages (found over 120 days ago) and a second proposal for the same publisher are rejected; each cycle counts the reasons (`stages.partnerships`).
- **Pilot**: each publisher is fixed to one arm by a hash of its domain (value-led vs ordinary resource pitch), at most 10 open proposals per arm. Only a proposal the owner sent by hand from Gmail (restored from the Sent folder) counts; an automatic engine pitch supersedes it and a submitted contact form is left out (it may carry the ordinary message). Outcomes count only after 21 days, per unique publisher, with 95% intervals; the comparison is exploratory until each arm has 30 matured publishers. It measures replies and links, not SEO impact. It stops (`partnership_pilot.stop`) at opt-outs above 10% or bounces above 5% of 5+ sent, or the owner rejecting most of 6+ proposals.
- **Rollout**: read the drafts for a week without sending; then send at most 10 per arm by hand, editing each; review at 21 days. **Rollback**: the stage only writes `partnerships` in the vault and two public counts; reverting the commit removes the stage, and old entries are ignored.

## Alerts

Every cycle's self-diagnosis (`diagnose()` in `scripts/autopilot/health.mjs`) publishes its alerts in the public summary, counts only. Today shows the `action` and `warn` ones as to-do cards: replies, decisions, return links and form messages as their own cards, the DataForSEO funding alerts as one card, and `discovery_saturated`, `no_qualified` and `dataforseo_errors` only under Engine room, with the `info` notes. The `alert` job (`scripts/autopilot/notify.mjs`) opens one GitHub issue per code that needs you, titled "LinkForge: <code>" and labelled `linkforge-alert`: every `action`, plus the warnings `vault_size`, `prospect_inflow_low`, `replies_waiting`, `replies_unmatched`, `sender_identity_incomplete`, `exchange_owed`, `repo_size` and `backlinks_lost`. An issue is rewritten when its message changes, gets one comment when it escalates, and closes itself after 2 cycles without the problem (a rule the cycle could not evaluate, on a weekend or during a hold, does not count as a clear).

| Code | Level | What it means | What to do | GitHub issue |
| --- | --- | --- | --- | --- |
| `owner_decision_pending` | action | A publisher said yes with a condition (a fee, a link back, a guest post) that Autopilot cannot settle: a second fee request, a fee request in a conversation you answered or settled yourself, a fee with no related page on your other sites to offer instead, a guest post, or a link back from a site we did not offer. A first fee request whose automatic answer only waits for tomorrow's credits or the recipient's business hours is not counted. Autopilot never agrees to terms. | Answer in the same Gmail thread, then Mark handled. A fee needs your explicit approval. | Yes |
| `replies_waiting` | warn | Publisher replies wait for an answer: drafted in Gmail Drafts, or no draft could be written. | Send (or edit) the drafts in Gmail, then Mark handled. | Yes |
| `replies_unmatched` | warn | Replies to your outreach in the last 7 days that match no prospect (a colleague or another address answered). Nothing answers them, and follow-ups to that publisher stopped. | Find them in Gmail (your subject lines, "Re:") and answer yourself. | Yes |
| `exchange_owed` | warn, action | Return links you promised in a 3-way exchange are due within 7 days (warn) or overdue (action). | Today → Add your return link → Copy HTML & open your page, publish, then I placed it. | Yes |
| `gsc_rejected` | action | Google refused the saved Search Console key (deleted or disabled key, removed service account) or the value is not a service-account JSON key; no index status, clicks or impressions are read. | Create a new JSON key for the same service account (Keys → Add key → JSON) and paste the whole file in ⚙ Settings. | Yes |
| `gsc_api_disabled` | action | The Google Search Console API is not enabled in the key's Google Cloud project. | Cloud console → APIs & Services → Library → enable Google Search Console API. | Yes |
| `gsc_no_access` | warn | The service account cannot read some of our properties (they are named), or Google refused requests for lack of permission. | Search Console → each named property → Settings → Users and permissions → Add user → the key's service account, Restricted; raise a property to Full only if it still refuses requests. | No |
| `bing_site_missing` | warn, action | Bing Webmaster Tools does not know some of our sites (warn, named), or refused the key for every site (action). | Bing Webmaster Tools → Add site → Import from Google Search Console; for a refused key, Settings → API access → Generate, and paste it in ⚙ Settings. | Only as an action |
| `backlinks_lost` | warn | Backlinks confirmed lost in the last 7 days (missing on two reads at least 3 days apart, or the page gone twice 7 days apart), with counts by reason: page gone, link removed, redirected. | Unlock the dashboard and open the Backlinks list to see each page and why; any note to an editor goes through the normal outreach approval and suppression rules. Clears itself 7 days after the loss. | Yes |
| `site_not_indexed` | action | Under 10% of a site's pages (30+ recent URL Inspection verdicts) are in Google's index. Its pitches, follow-ups, form messages and proofs wait, as in an outage, until Google indexes it again (`google_index.index_hold`). Needs the Search Console key. | In Search Console for that site check Manual actions and Security issues, then inspect a few URLs live (rendering, canonical, robots). A site-wide drop is a site problem, not something backlinks fix. | Yes |
| `journo_requests` | action | A journalist's public #journorequest post (Bluesky, last 48 hours) asks for an expert on a topic one of your sites covers. Gmail Drafts holds one draft per request: the brief, the journalist's contact (addressed to their published email when the post gives one), your page to cite and an answer outline. Nothing is sent. | Replace the outline with your own first-hand answer and send it the same day: journalists quote from the first answers. Delete drafts you can't answer well. `JOURNO_REQUESTS=off` turns the channel off. | Yes |
| `cite_first` | info, action | Citations wait for you to add in WordPress: each is one link from an article of yours on another of your sites to a publisher's page on the same subject, before that publisher is pitched (an action when new ones were proposed this cycle). | Dashboard → Prospects → Citations to add: paste each link where it supports the text, as an ordinary source link, and update the post. Autopilot finds it on the next cycle and the pitch goes out saying your article already cites theirs; after 10 days without it the pitch goes out ordinarily. Set `CITE_FIRST=off` to stop. | Only as an action |
| `restoration_fixes` | action | Pages of yours that backlinks point to fail, confirmed by repeated checks (404/410, 5xx, an off-site redirect or loop, a canonical elsewhere, a noindex), and the fix is not marked applied yet. | Unlock the vault → Backlinks → Restoration proposals: apply the 301 (or restore the page, or remove the noindex) using the exact rule, backup and rollback shown, then tap **I applied it**. The next run fetches the live page and closes the proposal only if the fix is there. | Yes |
| `restoration_check_failed` | warn | A fix you marked applied is not live: the check saw the old answer (still 404, a 302 instead of a 301, a redirect to another page, a noindex). | Restoration proposals show what the check saw; correct it and tap **Check again** (re-checked daily for 14 days anyway). | No |
| `partnership_decisions` | info | Draft-only partnership proposals wait for your decision (and how many you approved but have not sent). | Unlock the vault → Prospects → Partnership proposals → **Approve** or **Reject**. Nothing is sent by Autopilot; an approved draft is yours to send from Gmail, and the Sent-folder check marks it sent. A rejected publisher is never proposed again. | No |
| `exchange_offers_proactive` | info | Proactive link-exchange offers are on (`LINK_EXCHANGE=abc`, an owner opt-in; the default is `abc_replies`): first pitches, form messages and follow-ups may offer a return link from a related page on another of your sites, and exchange answers may go out by themselves. Offers are capped per partner site and page and pause while return links are overdue, because Google counts excessive link exchanges as a link scheme. | Nothing, if intended. For answers only, ⚙ Settings → set `LINK_EXCHANGE` to `abc_replies` (only when a publisher asks, as a draft) or `off`. | No |
| `exchanges_paused` | info | New exchange offers pause while 3 or more return links are overdue; pitches still ask for the link alone. | Add the overdue links; offers resume by themselves. | No |
| `forms_ready` | info | Contact-form messages wait for you to paste (no new ones while the queue is full). | Optional: paste them and Mark sent, or Skip. | No |
| `vault_locked` | action | The vault could not be opened with the saved key: prospecting, outreach and reply reading are stopped, and the funnel shown is from an earlier cycle. | Restore the key that sealed it, or "Save this device's vault key to GitHub". Create a new vault key only if the key is lost ("The vault key" above). | Yes |
| `mailbox_rebuild_pending` | action, info | A new vault holds every send until contact history and opt-outs are read back from Gmail. Info while it progresses; an action when the mailbox cannot be read or it takes 2+ days. | Check the Gmail login, IMAP, and that Sent Mail and All Mail are visible to IMAP, then Save & run now. Never skip it. | Only as an action |
| `gmail_send_blocked` | action | Gmail refused to send (login refused or sending limit reached), so sending stopped for the rest of that cycle. | A new app password under ⚙ Settings, or wait for Gmail's limit; check the account for a security block. | Yes |
| `gmail_rejected` | action | Gmail rejected the saved login: drafts, sending and reply reading are stopped. | Re-enter the Gmail address and app password under ⚙ Settings. | Yes |
| `dataforseo_rejected` | action | DataForSEO rejected the saved login: DataForSEO searches and link gap are stopped; Webclaw searches (while it has budget) and the free sources continue. | Re-enter the DataForSEO API login and password under ⚙ Settings. | Yes |
| `webclaw_rejected` | action | Webclaw refused the saved API key (HTTP 401 on a search) or searches with it (HTTP 403), or the saved value is not a Webclaw key: the vault key, a GitHub token, or a value with a character no API key has, such as an invisible one copied with it (then nothing is sent to Webclaw); Webclaw searches stop and the other sources continue. | Save a Webclaw API key with search access under ⚙ Settings. | Yes |
| `webclaw_paused` | warn, info | Webclaw cannot search for the rest of the period although nothing stopped it: Webclaw reports its balance and has no plan credits left beyond purchased packs, which are never spent (warn), the `WEBCLAW_MONTHLY_CREDITS` budget used up (info), or `WEBCLAW_MONTHLY_CREDITS` under one search (10 credits), which turns Webclaw off (info). The other sources continue. | Plan credits: nothing if the plan is used up; if the Webclaw dashboard shows credits left, a developer checks the balance read in `scripts/autopilot/search.mjs`. Budget: raise `WEBCLAW_MONTHLY_CREDITS` within your plan, or wait for the next month. Off: nothing if on purpose; otherwise set it to at least 10 within your plan. | No |
| `webclaw_format` | warn | Webclaw refused the search requests or answered in an unexpected shape in 2 or more cycles in a row: its search API has probably changed. Webclaw stops each cycle; the other sources continue. | A developer compares one raw Webclaw search answer with `scripts/autopilot/search.mjs` and updates it. | No |
| `verifier_off` | action | No mailbox verifier is connected, or its daily limit is 0, so no email can be sent. | Add a Verifalia login, or set "Mailbox checks per day" (blank means 25), under ⚙ Settings. | Yes |
| `verifier_rejected` | action | Verifalia rejected the login (HTTP 401). | Confirm the account, save the Verifalia username (not the sign-up email) and password, and turn two-factor login off for that user. | Yes |
| `verifier_permission` | action | Verifalia accepted the login but the user may not read the balance or submit checks (HTTP 403). | In app.verifalia.com → Users, allow both, or save the main account login. | Yes |
| `hold_with_verified` | info, action | Verified inboxes wait while outreach is off; their proofs expire within 24 hours. Only a note while `OUTREACH_HOLD=YES` is on purpose. | Switch the outreach mode to hands-free, or leave it if the hold is deliberate. | Only as an action |
| `sending_stalled` | action | No new publisher was emailed on the last 2 send days with open windows although prospects are ready. Never raised on weekends, holds or dry runs. | Open Sending (Engine room): the message says whether credits ran out, the outreach stage was skipped, or the inboxes failed verification. | Yes |
| `low_throughput` | warn | Under 40% of the daily cap went out over the last 5 send days while prospects were ready. | Usually verification credits and pass rates set this ceiling; nothing to fix unless it persists. | No |
| `paid_discovery_dead` | action | 3 cycles of DataForSEO searches found 0 new sites; DataForSEO searches pause 3 days, and Webclaw searches (while Webclaw has budget, which the message then says) and the free sources continue. | Check one raw DataForSEO result against `scripts/autopilot/serp-unwrap.mjs` (a developer task). | Yes |
| `serp_format` | action | 90% or more of search results were discarded as platforms: the provider's result format has probably changed. | A developer updates `scripts/autopilot/serp-unwrap.mjs` (DataForSEO) or `scripts/autopilot/search.mjs` (Webclaw). | Yes |
| `holds` | info | Several queued inboxes are held, with the most common reason. | Nothing; held inboxes are re-checked after 3 days. | No |
| `prospect_inflow_low` | warn | No new publisher addresses for 3 cycles, or under 2 days of verification work left in the queue. | Free sources keep running. More inflow means funding discovery: a Webclaw key (or more `WEBCLAW_MONTHLY_CREDITS` within your plan), a DataForSEO top-up within the caps, or a Brave key. | Yes |
| `dataforseo_funds` | action | The DataForSEO balance is used up: DataForSEO searches and link gap pause; Webclaw searches (while it has credit) and the free sources continue. | Top up at app.dataforseo.com within the caps; paid discovery resumes by itself. | Yes |
| `dataforseo_low` | warn | The DataForSEO balance is under 1.50 USD. | Top up before it runs out. | No |
| `dataforseo_external` | warn | 1 USD or more of the DataForSEO balance was spent outside Autopilot in 7 days (another tool, or a manual dry run). | Check the usage log at app.dataforseo.com, or give Autopilot its own account. | No |
| `linkgap_unavailable` | info | The DataForSEO Backlinks API refused or failed. | Activate the Backlinks API if your plan lacks it; retried after 7 days. | No |
| `spend_cap` | info | Today's DataForSEO cap is reached; prospecting resumes tomorrow. | Nothing, unless you want to raise `DATAFORSEO_DAILY_USD`. | No |
| `paid_discovery_held` | info | Paid prospect search is held: the queue already holds `PAID_DISCOVERY_BACKLOG_DAYS` days of sending, or hands-free sending is paused for a missing postal address. Free sources still run. | Nothing for a full queue (it resumes by itself); set the postal address when that is the reason. | No |
| `discovery_saturated` | warn | Searches found no site that was not evaluated before. | Nothing: search volume halves and long-tail searches take priority. | No |
| `no_qualified` | warn | Searches produced no qualified prospect this cycle. | Nothing unless it repeats. | No |
| `dataforseo_errors` | warn | Many searches failed (any search provider); they are retried next cycle. | Nothing unless it lasts a day. | No |
| `queue_low` | info | Fewer than 20 pitch-ready prospects are queued. | Nothing; searches widen by themselves. | No |
| `templates_only` | warn | No AI writer is connected now (20 or more pitches sent so far). The message says whether every pitch so far was a fixed template, or how many were written by AI before the writer went away (an expired key). | Save a free Groq or Gemini key (or an Anthropic key) under ⚙ Settings, or check the Workers AI writer. | No |
| `no_pitchable_page` | warn | A site has no page worth pitching, so nothing is pitched for it. | List its best tool, data page or guide under `assets` in `functions/_lib/sites.js`, or publish one. | No |
| `site_failing` | action | One of your sites answers with server errors on 10 or more sitemap URLs. | Fix the site (hosting, database, firewall); it is re-checked every cycle. | Yes |
| `sender_identity_incomplete` | action | Hands-free sending is on without a postal address or without a sender name: nothing is sent automatically (fail closed; CAN-SPAM wants a valid postal address in every commercial email). Draft mode is not held. | Add it under ⚙ Settings. | Yes |
| `vault_size` | warn, action | The sealed vault is over 15 MiB (action from 22 MiB); Cloudflare Pages rejects files over 25 MiB. | A developer shrinks or moves `public/data/vault.json` before 25 MiB. | Yes |
| `repo_size` | warn, action | The repository is over 1 GB (action from 4 GB). | See "Repository growth" below. | Yes |
| `stage_<name>` | warn | A stage failed this cycle (the code names it, for example `stage_replies`). | Open the run log; it retries every cycle. A failing `replies` or `sent_check` stage holds sending. | No |
| `public_guard_failed` | action | Raised by the workflow: the privacy guard stopped this cycle's results from being published. | Open the failed run's "Guard against leaking private data" step. | Yes |

## Sites: adding, removing and pausing

The portfolio is `functions/_lib/sites.js`, public configuration only. Each entry has:

- `domain`: the bare domain (`example.com`).
- `topic`: a few words for searches and topical matching.
- `assets`: flagship pages worth pitching (full URLs); a tool site's homepage counts when listed.
- `competitors`: domains whose backlinks the link gap mines (only where ranking data supports them; may be empty).
- `market` (optional): `{"location": <DataForSEO location code>, "language": "en"}` for searches and audience sizing (the UK is `2826`; the default is the US, `2840`).
- `brand` (optional): the brand word used for unlinked-mention searches, when the domain's first label is not it.

Adding or removing a site is a commit to that file; the next cycle crawls it (or stops). Removing a site does not delete its prospects from the vault: they are no longer pitched, and an open 3-way offer that names it as the partner site is not restated and lapses. To stop outreach for a site without a code change, Pause it on the Sites tab.

## Renaming or transferring the repository

The repository name and the Pages hostname are written into the code. A rename or transfer needs all of these changed in one commit, then a new control token for the new repository on every device:

- `public/github-control.js`: `REPO` (the dashboard's Run, Stop, secrets and slots).
- `functions/_lib/ai-writer.js`: `DEFAULT_REPO`, and `LINKFORGE_REPO` in `wrangler.toml` (who may call the AI writer).
- `.github/workflows/autopilot.yml`: the allowed `ai_endpoint` host and the `LINKFORGE_AI_ENDPOINT` default (a new Pages hostname only).
- `public/autopilot-view.js`: the live dashboard link `LIVE` (a new Pages hostname only).
- `scripts/autopilot/util.mjs`: the crawler's user agent, which names the dashboard URL.
- `public/index.html`: the "Deployment instructions" link to this README.

Then reconnect the Cloudflare Pages project to the new repository (production branch `main`), and check `/api/setup` and `/api/ai/v1/models` as in README, "One Cloudflare deployment".

## Deploys and dashboard data (measured 2026-12-13)

| Measure | Before | After |
| --- | --- | --- |
| Cloudflare Pages builds from data-only cycle commits | 9–11 a day (Dec 7–11, one per cycle commit on `main`) | 0 (cycle commits carry the Pages skip flag; code commits still deploy) |
| Cycles a day while sending waits for the owner (waker keep-alive) | 9–11 (12 in the replayed day) | 5 |
| Outbound requests a day while blocked (445 per cycle, Dec 13 cycle) | about 4,000–4,900 | about 2,200 |
| Initial dashboard payload, Brotli (index, CSS, preloaded modules, summary) | about 184 KB (`autopilot-view.js` 84 KB, summary 37 KB, CSS 18 KB) | unchanged: every tab is rendered at first paint, so a large cut needs per-tab code splitting (not done) |

The first cycle after this merges shows whether Cloudflare honours the skip flag on `main`: its commit has a `test` check and no `Cloudflare Pages` check. If it still deploys, nothing breaks (the dashboard reads GitHub's copy either way).

## Repository growth

Every published cycle commits the sealed vault (about 2 MB; it is encrypted, so git cannot delta-compress it) and the public summary (about 250 KB). At about 8 cycles a day the repository grows by roughly 15 MB a day, or about 0.45 GB a month (estimates). GitHub recommends keeping a repository under 1 GB (and strongly under 5 GB), and every Cloudflare Pages build clones it.

Before each cycle the workflow reads the size GitHub reports for the repository (a number only, passed on as `LINKFORGE_REPO_SIZE_KB`). From 1 GB the self-diagnosis raises `repo_size` as a warning, which also opens a GitHub issue. From 4 GB it becomes an action. Nothing stops working at either point. The remedy is a developer change:

- Measured (Dec 2026): the last 7 days added 126 MiB over 74 commits (~1.7 MiB a cycle); the pack was 650 MiB, so 1 GB is about four weeks away at that pace.
- **Fewer cycles while sending waits for you** (automatic): when every send blocker is one only the owner can lift (postal address, sender name, verifier, owner hold), the waker no longer starts a cycle for each send window, only the 5-hour keep-alive (replies, link re-checks and monitoring continue). A replayed day: 12 cycles become 5.
- **Chunked vault, v3** (opt-in): set the repository variable `LINKFORGE_VAULT_FORMAT` to `v3` (Settings → Secrets and variables → Actions → Variables). Each cycle then rewrites only the chunks whose content changed. On a production-shaped benchmark (10,652 prospects, 20 cycles, `git gc --aggressive`) packed growth fell 61% (uniform changes) to 69% (changes concentrated in recent prospects). The costs: the file is about 1.7× larger (each chunk is compressed on its own), so the dashboard downloads more on unlock; sealing takes ~0.3 s instead of ~0.15 s; and the public file shows which chunks changed between cycles (never their content). The dashboard and the engine read v1, v2 and v3 alike.
  - **Rollback**: delete the variable (or set it to `v2`); the next cycle writes v2 with every record kept.
  - **Integrity**: each chunk is authenticated with its id, and an encrypted manifest lists every chunk; a chunk swapped for an older one, dropped or reordered makes the vault refuse to open instead of silently rolling part of the state back.
- The existing history stays unless the owner approves a history rewrite. That is a separate, risky step: every clone and fork must clone again afterwards.

## Cost rules

No paid search or verification call originates from the Cloudflare Pages dashboard or its Functions. The AI writer Function runs Workers AI, which the Workers Free plan includes (10,000 Neurons a day) and refuses beyond that instead of billing; on a paid Workers plan the excess would be billed. Autopilot's DataForSEO spend stays within `DATAFORSEO_DAILY_USD` and `DATAFORSEO_MONTHLY_USD`, Brave within `BRAVE_MONTHLY_REQUESTS`, Verifalia within its free daily credits (unless `VERIFALIA_ALLOW_PAID=YES`) and Hunter within `HUNTER_DAILY_LIMIT` (0 by default). Webclaw stays within `WEBCLAW_MONTHLY_CREDITS` (counted at 10 credits a search, the highest documented rate), only from the plan's monthly credits and never purchased packs when the balance can be read; an HTTP 402 stops it for the cycle. The balance read is not in Webclaw's published API reference, so the Engine room says when it could not be read (purchased packs are then not excluded). Webclaw's `WEBCLAW_MONTHLY_CREDITS` holds over each calendar month and over any 31 days in a row, so over each billing month too. Webclaw's and Brave's counts carry over from the last published summary, so a new vault key does not restart them. A cycle whose results are not published (■ Stop or a cancel during a live cycle, a failed privacy guard, a run that failed or timed out) is in no count, so the next cycle looks such cycles up in GitHub's run records (`scripts/autopilot/unpublished.mjs`; when the lookup fails it assumes one) and counts the rest of that day's Webclaw and Brave share as spent before it searches: Webclaw then resumes the next day, and at most one day's share goes uncounted however many runs are cancelled. Keep automatic top-ups and overage off in your Webclaw account. Spending by other tools on the same DataForSEO account is measured each cycle and reported as external spend.

## Local development

```bash
npm ci
npm test               # every Node test, network and mail faked; about a minute
npm run build          # Pages assets and syntax checks
npm run autopilot:dry  # one cycle on this machine
```

`npm run autopilot:dry` crawls every site (up to about 22 minutes), sends nothing and writes only `.autopilot-cache/`. With no secrets in the environment it makes no paid or credentialed call; do not export production secrets into the shell you run it from (see the dry-run note above). The standalone Python GSC script has its own note, [`DIRECT-GSC-OUTREACH.md`](DIRECT-GSC-OUTREACH.md).

## The legacy manual tracker

The dashboard's "Legacy tools" are the old manual tracker. They run without a backend and store records in that browser's IndexedDB: nothing is synchronized to another device, sent or charged. "Save plan" records an action as `planned`, never as completed. Use Import data, Export CSV and Back up to move or keep those records.
