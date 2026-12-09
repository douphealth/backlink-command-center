# Moving the sealed operational state out of Git: a reversible design

Status: **design only**. Nothing here is implemented or deployed. It needs the owner's approval, an R2 bucket and a binding on the existing Pages project (no new Cloudflare project).

## Why

Measured on 2026-12-09:

| Measure | Value |
|---|---|
| `public/data/vault.json` (sealed) | 2.77 MB |
| Commits that changed it in the last 7 days | 58 |
| Repository pack | 650 MiB |

Every cycle commits a new 2.8 MB ciphertext to `main`, and that commit also triggers a Pages deploy. This causes three problems:

- **Growth:** the history grows by roughly 160 MB a week of incompressible ciphertext, and clones slow down with it.
- **Retention:** every past state stays retrievable forever by anyone who can read the repository. It is sealed, but a key leaked later would open all of it.
- **Lost updates:** the hourly race between cycles and dashboard writes is a lost-update risk. The compare-and-swap publish step guards it, but only for Git.

## Constraints (unchanged)

- Same sealing, same key, same `vault.json` format: no re-keying, no reset and no plaintext anywhere.
- The secure keystore and the manual fallback keep working.
- Fail closed: if the store cannot be read, or its version cannot be confirmed, the cycle does not send and does not publish.
- Compare-and-swap on every write. A conflicting write is refused, never merged silently.
- Every step can be reversed by changing one variable.

## Target

- **Storage:** the sealed blob lives in an R2 bucket bound to the **existing** Pages project. The existing Pages Function (`functions/api/[[path]].js`) serves it read-only at the same path, `/data/vault.json`, so the dashboard and `vault-worker.js` do not change.
- **Writes:** the workflow uploads with the R2 S3 API and a conditional `PUT`:
  - `If-Match: <etag read at cycle start>` for an existing object.
  - `If-None-Match: *` for the first write.
  - A `412` is the same "state changed while this cycle ran" refusal the Git publish gives today, and nothing is published.
- **Credentials:** the R2 credentials are a token scoped to that one bucket, stored as repository secrets. They never reach the browser.
- **Public summary:** `autopilot.json` (counts only) stays in Git and Pages, as today.

## Phases (each reversible by one setting, `VAULT_STORE`)

| Phase | `VAULT_STORE` | Authoritative | Behaviour | Exit check |
|---|---|---|---|---|
| 0 | `git` (today) | Git | No change. | n/a |
| 1 | `git+shadow` | Git | After a successful Git publish, the same bytes are written to R2 with compare-and-swap. Each cycle compares SHA-256(R2) with SHA-256(Git) and logs a mismatch as an error. | 7 days with zero mismatches and zero failed shadow writes. |
| 2 | `r2+git` | R2 | Reads and compare-and-swap writes go to R2. Git still receives the same bytes as a backup. The dashboard reads R2 through the Function, with the Git copy as fallback. | 7 days clean. Dashboard unlock tested on two devices. |
| 3 | `r2` | R2 | The workflow stops committing `vault.json`. The last Git copy stays, so no history is rewritten. | Owner approval. |

**Rollback:** from any phase, set `VAULT_STORE=git`.

- From phase 1 or 2, Git already holds the current bytes.
- From phase 3, first copy the R2 object back once with the same compare-and-swap rule (a workflow step), then flip the setting.

Nothing is deleted at any phase. Pruning old Git history is a separate, owner-approved decision.

## Tests required before phase 1

- An offline mock of R2 conditional requests:
  - `412` on a stale etag gives no publish and no send.
  - A read failure gives fail-closed.
  - The bytes match Git byte for byte.
- The existing `workflow-publish` compare-and-swap scenarios, repeated against the R2 path.
- A dashboard check that `vault-worker.js` opens the R2-served bytes unchanged.
