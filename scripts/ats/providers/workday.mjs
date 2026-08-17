// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Workday provider — hits the public CXS (Candidate Experience System)
// JSON endpoint that every Workday-hosted careers site talks to internally.
// There is no documented public API for this; the endpoint shape below was
// confirmed by testing real, live Workday tenants (see
// recipes/workday-connector.card.md for the verification log).
//
// Auto-detects from careers_url patterns like:
//   https://hp.wd5.myworkdayjobs.com/ExternalCareerSite
//   https://gsk.wd5.myworkdayjobs.com/en-US/GSKCareers
//
// Zero-token: pure HTTP + JSON, no LLM calls.

const HOST_PATTERN = /^([a-z0-9-]+)\.wd\d+\.myworkdayjobs\.com$/i;

// Workday's public API hard-caps page size at 20 regardless of what is
// requested — verified against multiple tenants during testing.
const PAGE_SIZE = 20;
// Safety cap so a misbehaving tenant (or an unexpected total) can never
// turn one company into an unbounded number of requests.
const MAX_PAGES = 25; // 25 * 20 = 500 jobs per company, per scan

function parseCareersUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const hostMatch = parsed.hostname.match(HOST_PATTERN);
  if (!hostMatch) return null;

  // Path is either `/{site}` or `/{locale}/{site}` (e.g. `/en-US/GSKCareers`).
  // Locale segments look like xx-XX; anything else is treated as the site.
  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length === 0) return null;
  const localeRe = /^[a-z]{2}-[a-z]{2}$/i;
  const site = localeRe.test(segments[0]) ? segments[1] : segments[0];
  const locale = localeRe.test(segments[0]) ? segments[0] : 'en-US';
  if (!site) return null;

  return {
    host: parsed.hostname,
    tenant: hostMatch[1],
    site,
    locale,
  };
}

function assertWorkdayHost(hostname) {
  if (!HOST_PATTERN.test(hostname)) {
    throw new Error(`workday: untrusted hostname "${hostname}" — must match *.wd<N>.myworkdayjobs.com`);
  }
}

/** @type {Provider} */
export default {
  id: 'workday',

  detect(entry) {
    const parsed = parseCareersUrl(entry.careers_url || '');
    if (!parsed) return null;
    return { url: `https://${parsed.host}/wday/cxs/${parsed.tenant}/${parsed.site}/jobs` };
  },

  async fetch(entry, ctx) {
    const parsed = parseCareersUrl(entry.careers_url || '');
    if (!parsed) throw new Error(`workday: cannot derive tenant/site for ${entry.name}`);
    assertWorkdayHost(parsed.host);

    const apiUrl = `https://${parsed.host}/wday/cxs/${parsed.tenant}/${parsed.site}/jobs`;
    const allPostings = [];
    let total = null;

    for (let page = 0; page < MAX_PAGES; page++) {
      const offset = page * PAGE_SIZE;
      let json;
      try {
        json = await ctx.fetchJson(apiUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ appliedFacets: {}, limit: PAGE_SIZE, offset, searchText: '' }),
          redirect: 'error',
        });
      } catch (err) {
        // Distinguish "this tenant/site doesn't exist" (404-ish) from a
        // genuine transient failure isn't reliable from status code alone
        // on Workday — surface the raw error and let the caller record it
        // as ERROR rather than guessing it means EMPTY.
        throw new Error(`workday: request failed for ${entry.name} at offset ${offset} — ${err.message}`);
      }

      if (total === null) total = typeof json?.total === 'number' ? json.total : 0;

      const postings = Array.isArray(json?.jobPostings) ? json.jobPostings : [];
      allPostings.push(...postings);

      if (postings.length < PAGE_SIZE) break; // last page
      if (allPostings.length >= total) break; // caught up to reported total
    }

    return allPostings.map(p => ({
      title: p.title || '',
      // NOTE (documented limitation): this assumes the tenant's public job
      // URL follows the common /{locale}/{site}{externalPath} pattern.
      // This was verified against the tenants tested in the honest run,
      // not against every possible Workday tenant — some tenants may use
      // a different public URL shape than their API path.
      url: p.externalPath ? `https://${parsed.host}/${parsed.locale}/${parsed.site}${p.externalPath}` : '',
      company: entry.name,
      // NOTE (documented limitation): Workday's list endpoint returns a thin
      // `locationsText` field that is sometimes a real place ("Fort Collins,
      // Colorado") and sometimes a count ("2 Locations") instead of an
      // actual location. The full address requires a second request per
      // job to the /job/{externalPath} detail endpoint, which this
      // connector does not make (kept zero-extra-request per posting to
      // stay fast across many companies) — flagged here rather than
      // silently presenting a count as if it were a place.
      location: p.locationsText || '',
      // Workday's own bucketed recency string — "Posted Today",
      // "Posted Yesterday", "Posted N Days Ago", or "Posted 30+ Days Ago".
      // This is NOT an exact date; Workday's list endpoint does not
      // expose one. Treat this as approximate, coarse-grained recency
      // info only — see workday-connector.card.md.
      postedOn: p.postedOn || null,
      // Internal metadata (not part of the unified postings schema) — lets
      // callers that specifically need the full description (e.g. a skill
      // extractor) fetch it on demand via fetchJobDescription(), below,
      // without every consumer of this connector paying that extra
      // request cost. scan.mjs and any other plain consumer of this
      // connector ignores this field entirely.
      _detail: p.externalPath
        ? { host: parsed.host, tenant: parsed.tenant, site: parsed.site, externalPath: p.externalPath }
        : null,
    }));
  },
};

/**
 * Fetch the full job description body for a single posting, given the
 * `_detail` metadata attached to a job object returned by fetch() above.
 * Not part of the required Provider interface — an optional extra export
 * for callers (e.g. a skill extractor) that specifically need the full
 * description text, not just the title. Strips HTML tags to plain text.
 */
/**
 * Lightweight existence check for a candidate Workday URL — used by
 * auto-discovery (guessing a company's URL from its name) to test many
 * candidates quickly, without paginating through a full job list for
 * each one. Returns true if the tenant/site combination resolves to a
 * real, reachable Workday board (even if it currently has zero postings),
 * false if it doesn't.
 */
export async function probeCareersUrl(careersUrl, ctx) {
  const parsed = parseCareersUrl(careersUrl);
  if (!parsed) return false;
  try {
    assertWorkdayHost(parsed.host);
  } catch {
    return false;
  }
  const apiUrl = `https://${parsed.host}/wday/cxs/${parsed.tenant}/${parsed.site}/jobs`;
  try {
    await ctx.fetchJson(apiUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ appliedFacets: {}, limit: 1, offset: 0, searchText: '' }),
      redirect: 'error',
    });
    return true;
  } catch {
    return false;
  }
}

export async function fetchJobDescription(job, ctx) {
  if (!job?._detail) return '';
  const { host, tenant, site, externalPath } = job._detail;
  const lastSegment = externalPath.replace(/\/+$/, '').split('/').pop();
  const detailUrl = `https://${host}/wday/cxs/${tenant}/${site}/job/${lastSegment}`;
  try {
    const data = await ctx.fetchJson(detailUrl, { method: 'GET' });
    const html = data?.jobPostingInfo?.jobDescription || '';
    return String(html).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  } catch {
    return '';
  }
}
