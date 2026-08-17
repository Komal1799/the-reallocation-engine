# workday-connector.card.md

**Component:** `scripts/ats/providers/workday.mjs` + EMPTY/ERROR logging patch to `scripts/ats/scan.mjs`
**Closes:** Ch 8 gap: "A new ATS provider connector... Must be zero-token, write to the unified postings schema, and separate EMPTY from ERROR."
**Author:** Komal Khairnar
**Status:** Tested against 6 real companies plus 2 deliberate break cases. One real bug found and fixed during testing (see Failure Mode 1).

---

## Purpose

Workday powers career sites for a large share of large enterprises and healthcare/pharma companies. Before this connector, the engine could only see postings from Greenhouse and Lever, meaning any company on Workday was invisible to the engine, indistinguishable from a company with zero open roles.

This gap was found firsthand: an earlier live skill-demand scan against a list of real target companies showed 9 of 15 (60%) returning no data, because they run on Workday. This connector closes that gap using Workday's internal CXS (Candidate Experience System) JSON endpoint. It is undocumented publicly, but confirmed real and stable enough to build against (see Dependencies).

## What it can verify

- That a given company's Workday careers URL resolves to a real, live posting feed (`status: ok`, with a real job count)
- That a company's Workday board is reachable but genuinely has zero open postings right now (`status: empty`)
- That a request to a Workday URL failed (wrong site slug, non-existent tenant, malformed URL, or a Workday-side error), recorded as `status: error` with the real HTTP status and message
- Job title, a public job URL, and a location string, for each posting found

## What it cannot verify

- **The true total postings for large companies.** A safety cap (`MAX_PAGES = 25`, 500 jobs per company per scan) means companies with more than 500 open roles are undercounted, not fully enumerated. In this run, 5 of 6 real companies (HP, Labcorp, GSK, 3M, P&G) hit exactly this cap, meaning their true totals are unknown, not confirmed at 500.
- **Precise job location for every posting.** Workday's list endpoint returns `locationsText`, which is sometimes a real place ("Fort Collins, Colorado") and sometimes just a count ("2 Locations"). The connector does not make a second per-job request to resolve this, to keep scans fast across many companies, so some `location` values in the output are a count, not a place, and this is not currently distinguished in the data itself.
- **Whether a given company's Workday tenant follows the URL pattern this connector expects.** Some companies customize their careers site enough that the standard `{tenant}.wd<N>.myworkdayjobs.com/{site}` pattern doesn't apply. In those cases `detect()` returns `null` and the company is silently skipped as unmatched, not logged as an error, which is a known blind spot (see Failure Mode 4).

## Dependencies

- Workday's internal CXS JSON endpoint (`/wday/cxs/{tenant}/{site}/jobs`). This is **not a documented public API**; it is the same endpoint Workday's own career-site frontend calls internally. It could change or be restricted at any time without notice (see Failure Mode 3, Drift).
- No new npm dependencies. Reuses the existing `fetchJson` helper from `providers/_http.mjs`.
- `data/ats/portals.yml` (gitignored, local-only) must list each company with `provider: workday` and a real `careers_url`.

## Annotated commands

```bash
# Dry run: scan all enabled companies, write nothing
node scripts/ats/scan.mjs --dry-run

# Real run: writes to pipeline.md, scan-history.tsv, and
# the new company-scan-status.tsv (this connector's main deliverable)
node scripts/ats/scan.mjs

# Scan a single company only
node scripts/ats/scan.mjs --dry-run --company HP

# Confirm liveness verification (Playwright) works against Workday
# postings without any Workday-specific changes; it operates on the
# unified job shape, not on provider internals
node scripts/ats/scan.mjs --dry-run --company HP --verify
```

Output of a real run is recorded in `data/ats/company-scan-status.tsv`, one row per company per scan, with columns `date, company, provider, status, job_count, detail`.

## What it produces

For each enabled Workday company in `portals.yml`:
- Zero or more entries in `data/ats/pipeline.md` (new postings, pending review)
- Zero or more entries in `data/ats/scan-history.tsv` (dedup ledger)
- Exactly one row in `data/ats/company-scan-status.tsv`, with status `ok`, `empty`, or `error`

## A separate demo built on top of this connector

`scripts/ats/dashboard-server.mjs` is a local, browser-based tool that consumes this connector's output, built to make the connector's real value visible and testable interactively. It does three additional things this connector itself does not:

- **Identifies which ATS a company actually uses, not just Workday.** A Multi-Company Search feature tries Greenhouse, then Lever, then Workday's auto-discovery, in that order, for any company name typed in. This is possible because Greenhouse and Lever slugs are reliably guessable from a company's name (a lowercase, no-space version usually works), unlike Workday, which needs the verified-list approach this connector's own card documents. Any company found this way is saved for future use, tagged with the real ATS it was found on.
- **Reads each matched posting's full job description** (not just the title) and extracts mentions of specific, named skills (SQL, Python, Spark, Airflow, Snowflake, and others) using a fixed keyword list, regardless of which of the three ATS platforms the posting came from.
- **Ranks those skills by real frequency** across every scanned company's live Data Engineer / Data Analyst postings, mixing Workday, Greenhouse, and Lever results together into one combined ranking, so a student can see, concretely, which 3-4 skills actually show up most often in real open roles right now, rather than facing an undifferentiated, overwhelming list of every technology a job description happens to mention.

This is a real, live aggregation over whatever companies are currently in the scanned list, not a claim about the industry as a whole, and not a substitute for a larger labor-market study. The skill-matching itself is title-and-description keyword matching, the same documented limitation as the connector's own title-only matching elsewhere in this card: it will miss skills phrased in ways the keyword list doesn't anticipate, and it can only ever reflect the specific companies someone has chosen to scan.

**To run it:**

```bash
node scripts/ats/dashboard-server.mjs
```

No build step, no API keys, no separate install beyond what `npm install` already covers for the rest of the engine. It starts a local server and opens automatically at `http://localhost:5175`. Stop it with `Ctrl+C` like any other Node process.

---

## Failure modes (≥4, including drift and contract-violation)

### 1. Locale-casing bug (found and fixed during testing)
**What happened:** The connector's locale-detection regex originally only recognized locale segments written as `en-US` (capital letters). Labcorp's real URL uses `en-us` (lowercase), which caused the connector to misread the locale segment as the site name, and fail with a real HTTP 404.
**Status:** Fixed. The regex is now case-insensitive (`/^[a-z]{2}-[a-z]{2}$/i`). Re-tested against Labcorp after the fix: went from a hard error to 500 real postings found.
**Residual risk:** This was found by testing 6 real tenants. A tenant with some other URL quirk we haven't seen (for example a locale segment with an unusual format, or three path segments instead of two) could still break silently or loudly in a way this connector doesn't yet handle.

### 2. Drift: the endpoint is not a stable, versioned contract
**What it is:** The CXS endpoint is Workday's own internal API, not a documented public contract. Workday can change the response shape, field names, or the endpoint path itself at any time, with no changelog and no warning, because it is not meant for third-party consumption.
**What would happen:** A field rename (for example `jobPostings` renamed to something else) would cause `Array.isArray(json?.jobPostings)` to evaluate false, silently returning zero postings for every company, which would be logged as `status: empty` for every single company, not `status: error`, because the request itself would still succeed with a 200. This is a real blind spot: a full silent failure across all Workday companies at once would currently look identical to "no one hired anyone this week."
**Mitigation in place:** None automated yet. The honest limitation is stated here rather than hidden. A future improvement would be a schema-shape assertion that throws (and logs as `error`) if `total` or `jobPostings` are missing entirely, rather than defaulting silently to zero.

### 3. Contract violation: malformed `portals.yml` entries
**What it is:** If a `portals.yml` entry has `provider: workday` but a `careers_url` that isn't a real Workday URL (typo, wrong domain, missing entirely), `parseCareersUrl()` returns `null`, and `fetch()` throws `"workday: cannot derive tenant/site for {name}"`.
**What actually happens (tested):** This is correctly caught by `scan.mjs`'s existing try/catch and recorded as `status: error` in `company-scan-status.tsv`, confirmed directly via the `WrongSiteSlug` and `FakeCompanyDoesNotExist` break-test entries, which both produced real HTTP error responses correctly logged as `error`, not silently swallowed.
**Not yet tested:** A `portals.yml` entry missing the `careers_url` field entirely (rather than having a malformed one). This should fail the same way, but hasn't been explicitly verified with an empty-field test case.

### 4. Non-matching tenants are silently skipped, not logged
**What it is:** If a company's Workday-hosted careers page doesn't follow the standard `{tenant}.wd<N>.myworkdayjobs.com/{site}` URL shape (for example a fully custom domain that proxies to Workday underneath), `detect()` returns `null`. In `scan.mjs`, a company with no matching provider is counted in `skippedCount`, a plain number in the console summary, and does **not** get a row in `company-scan-status.tsv` at all.
**Why this matters:** This means a company that is silently unmatched looks identical, in the persistent record, to a company that was never listed in `portals.yml` in the first place. There is currently no way to distinguish, from the log file alone, "we don't track this company" from "we tried to detect this company's ATS and failed." This is a real, undocumented-until-now gap in the engine's broader provider-resolution logic, not specific to Workday, but it directly affects how trustworthy Workday coverage claims can be.

### 5. Location field is sometimes a count, not a place
See "What it cannot verify" above: `locationsText` can read `"2 Locations"` instead of an actual city/state. This connector does not currently flag which of its outputs are affected, so a downstream reader (or the skill-demand dashboard) could mistake a count for a real location filter match.

---

## Ethics gate

- **Privacy:** `data/ats/portals.yml`, `scan-history.tsv`, and `company-scan-status.tsv` are all covered by the existing `data/ats/.gitignore`. Confirmed no private search data is staged for commit.
- **Honesty:** No number in this connector's output is invented. Every `job_count` traces directly to a real HTTP response; every `status` traces to either a successful parse or a caught exception with its real message recorded. The 500-cap ambiguity (Failure Mode described above) is disclosed here rather than presented as a true total.