# Deploy LinkForge without a Cloudflare setup maze

## The only path: Cloudflare Pages + GitHub Actions

Your existing Cloudflare Pages project is the app home. Keep the Git integration pointing to `douphealth/backlink-command-center`, production branch `main`, output directory `public`, build command `npm run build`, framework None, root `/`. Autopilot itself runs in GitHub Actions (`.github/workflows/autopilot.yml`) and publishes its results by committing them, which redeploys Pages.

You **do not** need to create a D1 database, Access organization, API secret, RackNerd service, Docker container or administrator password to open the dashboard.

1. Push or merge code to `main`.
2. Wait for the existing Pages deployment to succeed.
3. Open the same Pages URL and use the dashboard.

`wrangler.toml` at the root is the Pages project's own configuration (the Workers AI binding for the free pitch writer and its plain variables). Never add a root `wrangler.jsonc` with Worker-only settings: it may override or confuse the Pages configuration.

## The earlier Worker was removed

The single-Worker + D1 backend (its own Worker entry, D1 database and hourly cron) was never deployed from this repository and was removed in December 2026. If a `linkforge-command-center` Worker or a `linkforge-db` D1 database exists in your Cloudflare account from a manual deploy, delete both under Cloudflare → Workers & Pages: that Worker's hourly cron had its own DataForSEO path, outside Autopilot's spending caps.

## If `/api/setup` shows HTML or 404

An old Pages SPA route may still return HTML for an unknown `/api/*` URL. The dashboard checks the MIME type and does **not** JSON-parse HTML; it opens the browser workspace. For a Git-connected Pages build, `functions/api/[[path]].js` makes `/api/setup` return JSON (`mode: browser_workspace`) after deployment. For static-only direct uploads, Pages Functions aren't included; the dashboard still works, while public HTTP site checks and the free AI pitch writer are unavailable.

## If the dashboard is empty

This is not an error. LinkForge only shows actual recorded work: Autopilot's results appear after its first cycle. The legacy manual tracker shows only records created or imported in that browser. There are no fabricated backlinks, sends, GSC rankings or DataForSEO charges.

## Browser storage scope (legacy manual tracker)

IndexedDB is tied to your browser profile and Pages origin. Records persist across normal reloads and Pages redeployments at the **same hostname** as long as you retain that browser's site data. Export a backup before changing to a custom domain, clearing site data or switching devices. No cross-device sync is promised for these records.
