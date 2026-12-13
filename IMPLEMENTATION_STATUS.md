# LinkForge release status — 2026-12-13

Branch: existing draft PR #95. Production main and sending configuration are unchanged.

## Candidate changes
- Central readiness blockers passed to reply execution and verification.
- Exact, verified editorial attribution and recovery checks; conditional 304 checks recognized.
- Backup scheduler respects owner-only holds.
- Vault v3 reader concurrency/expansion limits and authenticated timestamp.
- Summary binds the exact encrypted vault bytes using SHA-256; private actions pause on mismatch.
- Acquisition allocation learns from mature, unique, verified editorial publisher outcomes, not reply-only lift. Neutral when evidence is insufficient.
- Paid acquisition backpressure recognizes configuration and delivery holds.

## Acceptance and rollout
Review full CI on the latest head. Run browser E2E and replay the daily workload; do not claim new links or cost reductions until measured. Confirm seven live recovery destinations with the owner before editing sites. Connect authorized measurement accounts. Keep live outreach and spending unchanged until approved.

Vault v3 remains opt-in. Before reverting to code without v3 support, remove LINKFORGE_VAULT_FORMAT=v3 from the repository settings, run the current compatible engine and confirm the published vault format is v2-gzip and decryptable with the current key. Never roll back encrypted state to an older snapshot; reconcile all send history. Keep a secure backup and verify rollback on staging. The release commit must omit the Pages data-only skip marker.

## Remaining
Independent browser/production benchmarks; full five-workspace lazy-load refactor; private transactional storage cutover; explicit per-recipient permission workflow; original citation assets; portfolio API contract; real outcomes after owner-authorized recovery and editorial work. No new outreach or paid services activated.
