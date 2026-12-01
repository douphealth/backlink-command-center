# The standalone Python GSC script (optional)

> **Not part of Autopilot.** Autopilot reads Search Console itself (`scripts/autopilot/searchconsole.mjs` and `scripts/autopilot/demand.mjs`, with the `GSC_SERVICE_ACCOUNT_JSON` secret) for all 21 sites. This script covers only 10 of them, no workflow runs it, and nothing in this repository reads its output. It is kept, and still tested in CI, only until the owner confirms that no external cron (for example on the Hermes VPS) still runs it. After that it can be deleted together with `tests/gsc/`.

`scripts/direct_gsc_opportunities.py` ranks the pages of those 10 sites by Search Console impressions, position and click-through gap, read-only, through Google's official Search Console API with a service account. It sends no email, edits no site, discovers no contacts and makes no paid calls.

```bash
python3 -m pip install --user google-api-python-client google-auth
python3 scripts/direct_gsc_opportunities.py --days 90 --per-site 10 --output /path/to/gsc-targets.json
python3 -m unittest discover -s tests/gsc -p 'test_*.py'
```

It looks for the service-account key at two fixed paths on the Hermes VPS; to use another key file, set `GSC_SERVICE_ACCOUNT_FILE` to its path on that machine (never commit the key). The service account must have access to each Search Console property. Its scores are heuristics: Search Analytics exports omit anonymised queries and can be truncated. When Search Console cannot be reached it exits without writing anything; a site that fails is marked `ERROR` instead of being counted as zero, and the output file is replaced in one step.

To retire it: delete the cron entry that runs it on the operator's server (if any), then this script, `tests/gsc/`, this note and the CI step "Test the standalone Python GSC collector (not part of Autopilot)".
