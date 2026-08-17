# Verified-Data Attestation: contrib/workday-connector

This document traces every field and number this contribution emits back to its real source, per the engine's verified-data contract. Nothing here is a summary or a claim; each row is checkable against the actual code and the actual run recorded in `logs/RUN_LOG.md`.

---

## Boundary table: `scripts/ats/providers/workday.mjs` (the graded connector)

| Field | Where it comes from | Label |
|---|---|---|
| `title` | `p.title` from Workday's real CXS API response (`jobPostings[].title`) | **record** |
| `url` | Constructed by the script from `p.externalPath` (a real API field) combined with the tenant/site/locale parsed from the configured `careers_url`. The combination pattern itself is a documented assumption, not verified for every possible tenant. | **script-output**, derived from a record, with a disclosed pattern assumption (see card, "What it cannot verify") |
| `company` | Taken directly from the `name` field in `portals.yml` | **your-input** |
| `careers_url` (the config field, not a returned job field) | Provided directly by the operator in `portals.yml`, one per company. Workday tenant and site names are not reliably guessable from a company's name (unlike Greenhouse or Lever), so this cannot be auto-derived and must be supplied, and individually verified, by a person before the connector can use it. | **your-input**, required to be individually verified before use, not merely typed |
| `location` | `p.locationsText` from Workday's real API response | **record**, with a disclosed caveat: sometimes a place, sometimes a count (see card, Failure Mode 5) |
| `_detail.host/tenant/site/externalPath` | Parsed by the script from the configured `careers_url` via regex | **script-output** |
| `postedOn` (added to the returned object; not yet consumed by `scan.mjs` itself) | `p.postedOn` from Workday's real API response | **record**, explicitly disclosed as a coarse bucket, not an exact date (see dashboard section of the card) |

## Boundary table: `data/ats/company-scan-status.tsv` (the EMPTY/ERROR deliverable)

| Field | Where it comes from | Label |
|---|---|---|
| `date` | The system clock at run time (`new Date().toISOString().slice(0,10)` in `scan.mjs`) | **script-output** |
| `company` | Same as above, from `portals.yml` | **your-input** |
| `provider` | The literal string `"workday"`, hardcoded by the provider itself, not computed | **script-output** |
| `status` | `ok` if `job_count > 0` and no exception was thrown; `empty` if `job_count === 0` and no exception; `error` if an exception was caught. All three are computed directly from the real API response or the real caught error, never guessed. | **script-output**, derived from a record |
| `job_count` | `jobs.length`, a direct count of the real array returned by the API | **script-output**, derived from a record |
| `detail` | The real exception message (`err.message`) when `status: error`; empty otherwise | **record** (the raw error text is Workday's own real response) |

## Boundary table: the dashboard's additional fields (demo tool, not the graded contribution)

| Field | Where it comes from | Label |
|---|---|---|
| `skills` (array) | Keyword matching against `title` + full job description text, using a fixed, hardcoded keyword list (`SKILL_PATTERNS`) | **model-inference is NOT the right label here; this is deterministic keyword matching, no LLM involved.** Labeled: **script-output**, with a disclosed limitation (keyword list is not exhaustive, and title-only matching under-counts relative to the full-description Python version) |
| `medianSalary`, `socCode`, `socTitle` | Hardcoded in `ROLES`, sourced from `data/BLS/compact/soc_occupation_compact.csv` (real 2024 BLS OEWS data) and O*NET's own alternate-title crosswalk, checked manually against that file | **external-source** (BLS/O*NET), manually verified, not fetched live at run time |
| `ats` (greenhouse/lever/workday) in Multi-Company Search | The real provider that actually returned data for that company during the cascade attempt | **script-output**, derived from a record (a real successful or failed HTTP response per provider tried) |

---

## Every number traces

- **Job counts** in any `ok` row: traced to `jobs.length`, a real array from a real Workday API response. Never estimated.
- **The 500-job cap** seen in 5 of 6 test companies: traced to the hardcoded `MAX_PAGES = 25` constant in `workday.mjs`, multiplied by the API's own hardcoded page size of 20. This is a real, inspectable code constant, not a guess about what Workday returned.
- **HTTP status codes and error case IDs** in `error` rows: traced directly to Workday's own real API responses, reproduced with different case IDs across two separate real runs (2026-08-14 and 2026-08-16), confirming they are live responses, not cached or fabricated.
- **BLS median salary figures** ($135,980 for Data Engineer, $112,590 for Data Analyst): traced to specific rows in `data/BLS/compact/soc_occupation_compact.csv`, cross-checked against O*NET's own alternate-title field to confirm the SOC code mapping is real, not assumed.
- **Every `careers_url` in the test set**: individually confirmed by directly requesting that exact URL and getting a real Workday API response back, before the entry was ever added to `portals.yml`. None were guessed or assumed to be correct.

## The ethics gate

**Privacy check:**
`data/ats/portals.yml`, `data/ats/scan-history.tsv`, and `data/ats/company-scan-status.tsv` are all covered by the repo's existing `data/ats/.gitignore`, which ignores everything in that directory except `.gitignore` itself and `portals.example.yml`. Confirmed by direct inspection of that file (see `workday-connector.card.md`, Ethics gate section).

**Honesty check:**
No field in either boundary table above is invented. Every `status`, `job_count`, and error `detail` traces to a real HTTP response or a real caught exception. The one place a real limitation exists (the 500-job cap possibly under-representing a company's true total) is disclosed explicitly in the card and in this document, not hidden or rounded away.

**`npm run doctor` output:**

```
RECIPE DOCTOR, The Reallocation Engine
==========================================
ENVIRONMENT (required)
  [check] node       v24.11.1
  [check] python3    Python 3.11.9
ENVIRONMENT (optional, features degrade without these)
  [check] pandoc     pandoc 2.12
  (dash) libreoffice not found (PDF fallback)
  [check] playwright installed
RUNNABLE COMMANDS (npm script -> target file present?)
  [check] verify         scripts/conformance.mjs
  [check] manifest-check scripts/manifest-check.mjs
  [check] ats:scan       scripts/ats/scan.mjs
  ... (all listed scripts present)
DOMAIN DIRECTORIES
  [check] data/ats
  [check] scripts/ats
  ... (all present)
PRIVACY (no personal data committed)
  [check] no private/PII paths are tracked
RECIPES (44)
  with lifecycle frontmatter: 0   missing: 44
  (pre-existing, repo-wide gap across all 44 recipes; not introduced by
   this contribution and not part of the Ch 8 connector requirement)
SUMMARY
  environment: [check] runnable
  next: backfill recipe frontmatter (out of scope for this contribution)

Run 2026-08-16, after removing search/resume.json from git tracking
(it had been committed in an earlier, unrelated course assignment) and
moving it into the repo's gitignored private/ folder. The privacy check
was failing before this fix ("1 private/PII path(s) are git-tracked")
and passes cleanly after it, confirmed by re-running the command.
```

**`npm run verify` output:**

```
conformance: 135 files (77 md, 30 py, 25 js, 1 sh, 1 yaml, 1 json)
FAILED conformance: 1 file
  scripts/gitignore-large.sh: WSL execvpe(/bin/bash) failed, No such
  file or directory
```

This single failure is a pre-existing, unrelated Bash utility script (`scripts/gitignore-large.sh`, for auto-ignoring large files), not part of this contribution and not modified by it. It fails because it requires Bash via WSL, which is not configured on this Windows development machine, and it fails identically on any Windows setup without WSL installed, regardless of what branch or contribution is checked out. Fixing it would require installing WSL, a system-level change unrelated to the Workday connector itself, disclosed here rather than worked around or hidden.
