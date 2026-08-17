# workday-connector.md

**Recipe ID:** `contrib/workday-connector`
**Closes:** Ch 8 gap: a new ATS provider connector (Workday), zero-token, unified postings schema, EMPTY/ERROR separation.
**Companion doc:** `recipes/workday-connector.card.md` (human-facing card. Read that first if you are a person, not an AI agent, deciding whether to trust this recipe's output.)

---

## 1. Executive summary

This recipe scans one or more companies' Workday-hosted career sites for open postings, using Workday's internal CXS (Candidate Experience System) JSON endpoint. It is zero-token: pure HTTP + JSON, no LLM calls of any kind. It writes results into the engine's existing unified postings pipeline (`data/ats/pipeline.md`, `data/ats/scan-history.tsv`) and additionally writes a per-company outcome record (`data/ats/company-scan-status.tsv`) that did not exist anywhere in the engine before this contribution. This is the file that proves EMPTY (reached, zero postings) is distinguishable from ERROR (could not reach or parse), which is the specific requirement this recipe exists to satisfy.

This recipe does not discover which companies use Workday. It requires `data/ats/portals.yml` to already list each target company with `provider: workday` and a real `careers_url`. Discovering a company's Workday URL is a separate, best-effort, non-authoritative activity (see the dashboard's auto-discovery feature, which is explicitly a demo convenience, not part of this recipe's contract).

## 2. Required reads

An agent running this recipe MUST read these files, in this order, before executing anything:

1. `recipes/workday-connector.card.md`, the human card: what this component can and cannot verify, and its documented failure modes (locale-casing history, the 500-job pagination cap, the silent-skip gap for unmatched tenants, and others).
2. `scripts/ats/providers/workday.mjs`, the connector itself. Read the file-level comment block and every inline `NOTE (documented limitation)` comment before running anything against real data.
3. `scripts/ats/scan.mjs`, specifically the `appendCompanyStatus()` function and its surrounding comment block, which explains why `scan-history.tsv` alone cannot represent EMPTY vs ERROR.
4. `data/ats/portals.yml` (if it exists locally), to see which companies are actually configured. This file is gitignored and private; if it does not exist, stop and follow Step 3 of the workflow below before doing anything else.
5. `DATA_CONTRACT.md` at the repo root, the engine's overall verified-data rules, which this recipe's attestation must satisfy.

## 3. Phase gates

Each gate below has a real failure path. A step with no failure path is not a gate.

**Gate A: Config exists.**
Check: `data/ats/portals.yml` exists and contains at least one entry with `provider: workday`.
Failure path: if the file is missing, STOP. Do not fabricate a config. Tell the human operator to create it (see `data/ats/portals.example.yml` for the schema) and re-invoke this recipe afterward.

**Gate B: Provider loads.**
Check: `node scripts/ats/scan.mjs --dry-run` reports the workday provider was loaded (visible in the "Scanning N companies via providers" line; it will not error about "no providers loaded" if workday.mjs is present and syntactically valid).
Failure path: if provider loading fails, STOP. Report the exact console error. Do not attempt to patch or work around a load failure inside this recipe; that is a code-review-worthy problem, not a runtime one.

**Gate C: At least one company resolves.**
Check: the dry-run summary's "skipped, no provider matched" count is less than the total company count.
Failure path: if every company is skipped, STOP. This means `provider: workday` was not set correctly on any entry, or the file was misread. Do not proceed to a real run.

**Gate D: Ethics gate (privacy and honesty), before any non-dry-run write.**
Check: confirm `data/ats/portals.yml`, `data/ats/scan-history.tsv`, and `data/ats/company-scan-status.tsv` are all covered by `data/ats/.gitignore` (they are, by the existing repo-wide `*` ignore rule in that directory; verify this has not been locally overridden). Run `npm run doctor` if available and confirm it passes.
Failure path: if any of these files would be staged for commit, or `npm run doctor` fails, STOP. Do not run a real (non-dry-run) scan until this gate passes.

## 4. Primary stored tools

- `scripts/ats/providers/workday.mjs`, the connector. Exports `default` (the Provider interface: `id`, `detect()`, `fetch()`), plus two additional named exports used only by the demo dashboard, not by this recipe's own workflow: `probeCareersUrl()` and `fetchJobDescription()`.
- `scripts/ats/scan.mjs`, the orchestrator. Not new, but patched by this contribution to add `appendCompanyStatus()`.
- No stored script exists for discovering a company's Workday URL from its name alone. This recipe assumes `careers_url` values in `portals.yml` are already correct; producing them is out of scope here.

## 5. Workflow

Follow these steps in order. Do not skip ahead.

```bash
# Step 1: confirm dependencies are installed
npm install

# Step 2: Gate B check, confirm the provider loads and at least one
# company resolves, without writing anything yet
node scripts/ats/scan.mjs --dry-run

# Step 3: if Gate A failed (no portals.yml), create it from the template
# and add real, individually-verified companies with provider: workday
# and a real careers_url. Do not guess a URL and mark it as verified.
cp data/ats/portals.example.yml data/ats/portals.yml
# (edit data/ats/portals.yml by hand here)

# Step 4: re-run the dry run and confirm Gates B and C pass
node scripts/ats/scan.mjs --dry-run

# Step 5: Gate D check
npm run doctor

# Step 6: the real run (writes files)
node scripts/ats/scan.mjs

# Step 7: read the actual output before trusting it (Step 4 of the
# honest-run standard: plausibility audit)
cat data/ats/company-scan-status.tsv
```

If, at any point, a step's check fails, stop and follow that gate's failure path above. Do not continue the workflow past a failed gate.

## 6. Output contract

A real run produces:

- Zero or more new rows in `data/ats/pipeline.md`, one per new posting that passed the title and location filters.
- Zero or more new rows in `data/ats/scan-history.tsv` (the dedup ledger), same postings.
- Exactly one row per enabled Workday company in `data/ats/company-scan-status.tsv`, with columns `date, company, provider, status, job_count, detail`, where `status` is one of `ok`, `empty`, or `error`.

A run that produces a finding-shaped claim (for example "Company X has no open roles") without a corresponding row in `company-scan-status.tsv` tracing that claim to a real HTTP response is, by the book's own definition, the exact failure this recipe exists to prevent. If this recipe's output cannot be traced this way, do not report it as a finding. Report "not implemented yet" instead.

## 7. Verification checks

Before treating a run's results as trustworthy, confirm:

1. Every row in `company-scan-status.tsv` has a `status` of exactly `ok`, `empty`, or `error`, no other value.
2. For every `error` row, the `detail` column contains a real, non-empty message (not blank).
3. For every `ok` row, `job_count` is a positive integer greater than zero.
4. Run at least one deliberate break case per honest-run cycle: a malformed or nonexistent `careers_url` for a `provider: workday` entry, and confirm it produces `status: error`, not `status: empty` and not a silent crash of the whole scan.
5. Cross-check: pick one `ok` row and manually open one of its resulting URLs in `pipeline.md`, and confirm it is a real, live posting page, not a broken link.

## 8. Logging rules

- Every real (non-dry-run) invocation of `scan.mjs` MUST append to `data/ats/company-scan-status.tsv`. This happens automatically via `appendCompanyStatus()`; do not disable or bypass this.
- Every honest run performed as part of this recipe's evaluation MUST get one entry in the repo's `logs/RUN_LOG.md`, following the existing format used by prior entries in that file, not a separate new log file.
- Never log or commit the contents of `data/ats/portals.yml` itself (it may reveal a real person's private target company list). Only the aggregate `company-scan-status.tsv` output is safe to reference in write-ups, since it contains company names but not personal search intent metadata beyond that.

## 9. Stop conditions

Stop immediately, without completing the remaining workflow steps, if any of the following occur:

- Gate A, B, C, or D fails (see Section 3) and its failure path says to stop.
- `npm run doctor` reports a failure of any kind.
- A real run's `company-scan-status.tsv` output contains a status value other than `ok`, `empty`, or `error` (this would indicate the patched logging code itself has a bug; do not paper over it by manually correcting the file).
- Workday's CXS endpoint response shape changes in a way that causes every company to report `empty` in the same run (this is the drift failure mode documented in the card. A full silent failure looks identical to "no one hired anyone this week" and must be investigated, not accepted at face value).
- Any step would require committing `data/ats/portals.yml`, `scan-history.tsv`, or `company-scan-status.tsv` to version control. These must never be staged for commit.