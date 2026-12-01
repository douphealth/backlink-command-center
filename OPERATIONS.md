# Operations — LinkForge v7

## Autopilot (GitHub Actions)

`.github/workflows/autopilot.yml` has three jobs:

- **autopilot** runs the cycle. It parses publisher pages and mail, so its token can only read and is not kept on disk. When the leak guard passes, it hands `public/data/autopilot.json` and the sealed `public/data/vault.json` to the next job as a 1-day artifact.
- **publish** is the only job that may write to the repository. It runs on a fresh runner after a successful cycle whose guard passed. It gets no secrets, variables, dependency installs or repository scripts. It runs the guard again on the two files, commits them (`autopilot: <time> cycle`) and pushes, retrying a rebase up to 3 times. This redeploys Pages about half a minute after the cycle ends.
- **alert** opens, updates and closes `linkforge-alert` issues from a reduced file: codes, levels, messages and fixes, with any address masked. When the guard fails, nothing is published and the owner gets a `public_guard_failed` issue.

The send-window waker (`autopilot-waker.yml`) waits for the published results up to the cycle job's and the publish job's time limits combined.

## Repository growth

Every published cycle commits the sealed vault (about 2 MB; it is encrypted, so git cannot delta-compress it) and the public summary (about 250 KB). At about 8 cycles a day the repository grows by roughly 15 MB a day, or about 0.45 GB a month (estimates). GitHub recommends keeping a repository under 1 GB (and strongly under 5 GB), and every Cloudflare Pages build clones it.

Before each cycle the workflow reads the size GitHub reports for the repository (a number only). From 1 GB the self-diagnosis raises `repo_size` as a warning, which also opens a GitHub issue. From 4 GB it becomes an action. Nothing stops working at either point. The remedy is a developer change:

- Move the vault out of `main`'s history, either to a branch that each cycle replaces with a single commit, or into content-addressed shards that change only when their content does.
- The existing history stays unless the owner approves a history rewrite. That is a separate, risky step: every clone and fork must clone again afterwards.

## Browser workspace (the legacy manual tracker)

The dashboard's "Legacy tools" open without a backend and store records in IndexedDB. Use Prospects for manually sourced publishers and evidence links, Suppression for exclusions, and Portfolio sites for bounded public HTTP observations. Use **Import data**, **Export CSV** and **Back up** to move or preserve records. Nothing is synchronized to another device.

A local **Save plan** action records an action with status `planned`, not `completed` or `queued for autonomous execution`. The browser cannot verify backlinks or send emails while unattended. The DataForSEO and outreach controls stay disabled there, so nothing is charged or sent by accident.

## Cost rules

No paid DataForSEO calls originate from the Cloudflare Pages dashboard or its public site-check Function. Autopilot's DataForSEO spend stays within `DATAFORSEO_DAILY_USD` and `DATAFORSEO_MONTHLY_USD`. Spending by other tools on the same account is measured each cycle and reported as external spend.
