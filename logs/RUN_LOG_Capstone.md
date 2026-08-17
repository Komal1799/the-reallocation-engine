## contrib/workday-connector: Honest run

**Date:** 2026-08-14 (initial run), re-run 2026-08-16 for reproducibility
**Command:** `node scripts/ats/scan.mjs` (real run, not dry-run)
**Config:** `data/ats/portals.yml`, 6 real companies + 2 deliberate break-test entries

### Plausibility audit

Before trusting the output, three checks:

1. **Does a repeat run on a different day produce consistent, believable numbers, not identical canned output?** Yes. Church and Dwight's job count changed from 72 (Aug 14) to 73 (Aug 16), a small, realistic change consistent with one job being posted over two days. The five other real companies (HP, Labcorp, GSK, 3M, Procter and Gamble) held steady at exactly 500 both times.
2. **Are the two deliberate break-test entries producing genuinely different error case IDs each run, or a suspiciously identical cached response?** Confirmed different: the `errorCaseId` field in both break-test entries changed between the Aug 14 and Aug 16 runs (e.g. `WrongSiteSlug` went from `errorCaseId: 36A0E0MST3UFTA` to `errorCaseId: 6DAE3FMSV6YC0D`). This confirms each run is a real, live HTTP request to Workday, not a cached or fabricated result.
3. **Does "New offers added: 0" make sense, or does it look like the connector silently failed?** It makes sense: the dedup ledger (`scan-history.tsv`) correctly recognized 11 postings from this run as already seen from the prior scan, and skipped them rather than re-adding duplicates. This is the dedup logic working as intended, not the connector failing to find anything.

### Real terminal output (2026-08-16 run)

```
node scripts/ats/scan.mjs
Scanning 8 companies via providers (0 local parser; 0 skipped, no provider matched)

Portal Scan, 2026-08-16
Companies scanned:     8
Total jobs found:      2573
Filtered by title:     2467 removed
Filtered by location:  95 removed
Duplicates:            11 skipped
New offers added:      0

Errors (2):
  WrongSiteSlug: workday: request failed for WrongSiteSlug at offset 0, HTTP 404:
    {"errorCode":"S21","errorCaseId":"6DAE3FMSV6YC0D","httpStatus":404,"locale":"*",
     "message":"not found: Job_Posting_Site_ID=ThisSiteDoesNotExist","messageParams":{}}
  FakeCompanyDoesNotExist: workday: request failed for FakeCompanyDoesNotExist at offset 0, HTTP 422:
    {"errorCode":"HTTP_422","errorCaseId":"01C3A9MSV6YC0M","httpStatus":422,"locale":"*",
     "message":"","messageParams":{}}

Review new offers in data/ats/pipeline.md.
```

Resulting `data/ats/company-scan-status.tsv` (2026-08-16 rows):

```
date        company                  provider  status  job_count  detail
2026-08-16  WrongSiteSlug            workday   error   0          HTTP 404, Job_Posting_Site_ID=ThisSiteDoesNotExist
2026-08-16  FakeCompanyDoesNotExist  workday   error   0          HTTP 422
2026-08-16  Church and Dwight        workday   ok      73
2026-08-16  Labcorp                  workday   ok      500
2026-08-16  3M                       workday   ok      500
2026-08-16  Procter and Gamble       workday   ok      500
2026-08-16  HP                       workday   ok      500
2026-08-16  GSK                      workday   ok      500
```

### The deliberate break attempt

Two entries in `portals.yml` were specifically designed to try to break the connector's core claim (that EMPTY and ERROR are distinguishable):

- **`WrongSiteSlug`**: a real Workday tenant (`hp.wd5.myworkdayjobs.com`) with a deliberately invalid site name. Result: real HTTP 404, correctly logged as `status: error`, not `status: empty`.
- **`FakeCompanyDoesNotExist`**: a tenant subdomain that does not exist at all. Result: real HTTP 422, correctly logged as `status: error`.

Both break-test results were reproduced on a second, separate day (Aug 14 and Aug 16), with different `errorCaseId` values each time, confirming these are live checks against Workday's real servers, not a cached or hardcoded response.

### Metric readout

- **6 of 6 real companies reached successfully** (`status: ok`), 0 false errors on legitimate companies.
- **2 of 2 break-test entries correctly reported as `error`**, 0 false `empty` results on invalid input.
- **5 of 6 real companies (83%) hit the 500-job pagination safety cap** on both runs. Their true total job counts are unknown, not confirmed at 500 (see `workday-connector.card.md`, "What it cannot verify").
- Church and Dwight is the only company below the cap, and its count changed by exactly 1 between the two runs, consistent with real hiring activity, not a static or fabricated number.

### What the machine could not know

- Whether the 500-job cap on 5 of 6 companies represents their true total (could be 501, could be 3,000). The connector cannot verify this without removing the safety cap, which was a deliberate speed/safety tradeoff, not an oversight.
- Whether a company reporting `status: empty` (0 jobs, reached successfully) is between hiring cycles, has a hiring freeze, or has simply not posted anything at the moment checked. The connector can confirm the board was reached and is genuinely empty; it cannot explain why.
- Whether Church and Dwight's job count changing by 1 reflects a new posting, an old one being closed and a different one opened, or some other change entirely. The connector logs a count, not a diff or a reason.
- Whether a company not currently in `portals.yml` uses Workday at all. This recipe only reports on companies already listed; it does not discover new ones (see `workday-connector.md`, Section 1).