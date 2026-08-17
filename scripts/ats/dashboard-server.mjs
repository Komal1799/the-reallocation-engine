#!/usr/bin/env node

/**
 * dashboard-server.mjs — local interactive dashboard for the Workday connector.
 *
 * Not part of the graded connector contribution itself — this is a demo/
 * portfolio tool that wraps workday.mjs so it can be tested from a browser
 * instead of the terminal. No external dependencies: uses Node's built-in
 * http module and reuses the existing provider + http-context code.
 *
 * Usage:
 *   node scripts/ats/dashboard-server.mjs
 *   then open http://localhost:5175 in a browser
 */

import { createServer } from 'http';
import { pathToFileURL } from 'url';
import path from 'path';
import { fileURLToPath } from 'url';
import { exec } from 'child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';

import { makeHttpCtx } from './providers/_http.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.DASHBOARD_PORT || 5175;

// Persisted store for companies discovered (auto-detected or manually
// entered) via the dashboard, so they don't need to be rediscovered every
// time the server restarts. Lives under data/ats/, already covered by
// the repo's existing .gitignore for that folder (same privacy rule as
// portals.yml) — this is local search activity, not committed.
const DISCOVERED_PATH = path.join(__dirname, '..', '..', 'data', 'ats', 'discovered-companies.json');

function loadDiscoveredCompanies() {
  if (!existsSync(DISCOVERED_PATH)) return {};
  try {
    const raw = JSON.parse(readFileSync(DISCOVERED_PATH, 'utf-8'));
    // Normalize older-format entries (plain URL strings, saved before this
    // multi-ATS tagging existed) into the current {url, ats} shape,
    // assuming 'workday' since that was the only ATS this file ever
    // stored before now.
    const normalized = {};
    for (const [name, value] of Object.entries(raw)) {
      normalized[name] = typeof value === 'string' ? { url: value, ats: 'workday' } : value;
    }
    return normalized;
  } catch {
    return {};
  }
}

function saveDiscoveredCompany(name, url, ats = 'workday') {
  const key = name.trim().toLowerCase();
  discoveredCompanies[key] = { url, ats };
  mkdirSync(path.dirname(DISCOVERED_PATH), { recursive: true });
  writeFileSync(DISCOVERED_PATH, JSON.stringify(discoveredCompanies, null, 2), 'utf-8');
}

let discoveredCompanies = loadDiscoveredCompanies();

// Cross-platform "open in default browser" — Windows uses the `start`
// shell built-in (needs a real shell, hence exec with an empty title arg
// to avoid `start` misreading a URL with special characters as the
// window title), macOS uses `open`, Linux uses `xdg-open`.
function openInBrowser(url) {
  const platform = process.platform;
  const cmd = platform === 'win32' ? `start "" "${url}"`
    : platform === 'darwin' ? `open "${url}"`
    : `xdg-open "${url}"`;
  exec(cmd, (err) => {
    if (err) console.log(`(could not auto-open browser — open ${url} manually)`);
  });
}

// Skill keyword dictionary — ported from
// scripts/skill-demand-workday/jd_skill_extractor.py to keep both tools
// consistent. NOTE (documented simplification): the Python version scans
// both job title AND full description body, which requires one extra
// detail-page request per job. For a live dashboard scanning up to 500
// jobs per company, that would mean up to 500 additional requests per
// scan — too slow for an interactive demo. This dashboard matches
// against the TITLE ONLY, so it will under-count skills relative to the
// Python report for jobs that mention a skill only in the description
// body (e.g. "experience with dbt preferred" in a title that doesn't
// say "dbt"). That tradeoff is deliberate, not an oversight.
const SKILL_PATTERNS = {
  'SQL': ['sql', 'mysql', 'postgres', 'postgresql'],
  'Python': ['python'],
  'Spark': ['spark', 'pyspark', 'apache spark'],
  'dbt': ['dbt', 'data build tool'],
  'Airflow': ['airflow', 'apache airflow'],
  'Snowflake': ['snowflake'],
  'Kafka': ['kafka', 'apache kafka'],
  'AWS': ['aws', 'amazon web services', 's3', 'glue', 'athena', 'emr'],
  'Azure': ['azure', 'synapse', 'adf'],
  'GCP': ['gcp', 'google cloud', 'bigquery', 'dataflow'],
  'Databricks': ['databricks', 'delta lake', 'delta table'],
  'Kubernetes': ['kubernetes', 'k8s'],
  'Docker': ['docker', 'container'],
  'Terraform': ['terraform', 'infrastructure as code'],
  'Tableau': ['tableau'],
  'Power BI': ['power bi', 'powerbi'],
  'Looker': ['looker', 'lookml'],
  'Scala': ['scala'],
  'Java': ['java'],
  'Golang': ['golang', ' go '],
  'Redshift': ['redshift'],
  'Flink': ['flink', 'apache flink'],
  'Fivetran': ['fivetran'],
};

function extractSkills(title) {
  const lower = ' ' + title.toLowerCase() + ' ';
  const found = [];
  for (const [skill, patterns] of Object.entries(SKILL_PATTERNS)) {
    if (patterns.some(p => lower.includes(p))) found.push(skill);
  }
  return found;
}

// Verified Workday companies — individually confirmed against a live
// {tenant}.wd<N>.myworkdayjobs.com board during the honest run (see
// workday-connector.card.md). Separate from discoveredCompanies (above),
// which holds companies found later via auto-discovery or manual entry —
// keeping the two separate preserves which companies were verified
// during the original honest run vs. added afterward.
const VERIFIED_COMPANIES = {
  'hp': 'https://hp.wd5.myworkdayjobs.com/ExternalCareerSite',
  'church and dwight': 'https://churchdwight.wd1.myworkdayjobs.com/en-US/chdcareers',
  'labcorp': 'https://labcorp.wd1.myworkdayjobs.com/en-us/external',
  'gsk': 'https://gsk.wd5.myworkdayjobs.com/en-US/GSKCareers',
  '3m': 'https://3m.wd1.myworkdayjobs.com/en-US/Search',
  'procter and gamble': 'https://pg.wd5.myworkdayjobs.com/en-US/1000',
};

function getAllKnownCompanies() {
  const verifiedTagged = {};
  for (const [name, url] of Object.entries(VERIFIED_COMPANIES)) {
    verifiedTagged[name] = { url, ats: 'workday' };
  }
  return { ...verifiedTagged, ...discoveredCompanies };
}

function getKnownWorkdayUrls() {
  const all = getAllKnownCompanies();
  const out = {};
  for (const [name, entry] of Object.entries(all)) {
    if (entry.ats === 'workday') out[name] = entry.url;
  }
  return out;
}

// Role definitions — keyword sets used to filter postings by the selected
// role in the dropdown. Median salary figures are real BLS OEWS data
// (2024 national estimates) from data/BLS/compact/soc_occupation_compact.csv,
// mapped via O*NET's own official alternate-title crosswalk (verified
// directly against that file, not guessed):
//   Data Engineer -> SOC 15-1243 Database Architects
//     ("Big Data Engineer" is a literal O*NET alternate title for this code)
//   Data Analyst   -> SOC 15-2051 Data Scientists
//     ("Data Analyst" is a literal O*NET alternate title for this code)
// These are national medians, not role-specific to any one company or
// posting — a real, sourced number, not an inferred one.
const ROLES = {
  'Data Engineer': {
    // NOTE: 'big data' alone is deliberately NOT used here — it's a
    // substring of "Print Supplies Big Data Analyst" and similar titles,
    // which are Analyst roles, not Engineer ones. Using the fuller
    // phrase avoids that false match while still catching the real
    // O*NET alternate title ("Big Data Engineer") for this SOC code.
    keywords: ['data engineer', 'big data engineer', 'data infrastructure', 'data platform', 'etl'],
    // Defensive second layer: even with the tightened keyword above, a
    // title containing "analyst" is excluded from Data Engineer matches
    // outright — a title that names both would be genuinely ambiguous,
    // and it's safer to under-count than to misclassify an Analyst role
    // as Engineer.
    excludeKeywords: ['analyst'],
    socCode: '15-1243',
    socTitle: 'Database Architects (incl. Big Data Engineer)',
    medianSalary: 135980,
    wageYear: 2024,
  },
  'Data Analyst': {
    keywords: ['data analyst', 'business intelligence', 'bi analyst', 'reporting analyst'],
    // Same defensive logic in the other direction — e.g. "Business
    // Intelligence Engineer" would otherwise match on 'business
    // intelligence' even though it's an engineering title.
    excludeKeywords: ['engineer'],
    socCode: '15-2051',
    socTitle: 'Data Scientists (incl. Data Analyst)',
    medianSalary: 112590,
    wageYear: 2024,
  },
};

function titleMatchesRole(title, role) {
  const lower = title.toLowerCase();
  const def = ROLES[role];
  if (!def) return false;
  if (def.excludeKeywords?.some(k => lower.includes(k))) return false;
  return def.keywords.some(k => lower.includes(k));
}

// US-location check — same substring approach as buildLocationFilter() in
// scan.mjs, extended with a full state-name list. Workday location strings
// vary a lot ("Spring, Texas, United States of America", "USA - Pennsylvania
// - Marietta", "Remote - Minnesota") — a plain "united states"/"usa" check
// alone misses "Remote - Minnesota" entirely, so state names are matched too.
const US_STATES = [
  'alabama','alaska','arizona','arkansas','california','colorado','connecticut',
  'delaware','florida','georgia','hawaii','idaho','illinois','indiana','iowa',
  'kansas','kentucky','louisiana','maine','maryland','massachusetts','michigan',
  'minnesota','mississippi','missouri','montana','nebraska','nevada',
  'new hampshire','new jersey','new mexico','new york','north carolina',
  'north dakota','ohio','oklahoma','oregon','pennsylvania','rhode island',
  'south carolina','south dakota','tennessee','texas','utah','vermont',
  'virginia','washington','west virginia','wisconsin','wyoming',
];
function isUsLocation(location) {
  if (!location || typeof location !== 'string') return false;
  const lower = location.toLowerCase();
  if (lower.includes('united states') || lower.includes('usa') || lower.includes('u.s.')) return true;
  return US_STATES.some(state => lower.includes(state));
}

// Computes how many days ago a job was posted, and whether that figure
// is exact or only a lower bound. Greenhouse (postedAt from updated_at)
// and Lever (postedAt from createdAt) give real timestamps — exact.
// Workday only gives a bucketed string ("Posted Today", "Posted 3 Days
// Ago", "Posted 30+ Days Ago") — exact for small numbers, but "30+" is
// only a lower bound: the real value could be 45, 90, anything ≥ 30.
function daysSincePosted(job) {
  if (job.postedAt) {
    const posted = new Date(job.postedAt);
    if (!isNaN(posted.getTime())) {
      const days = (Date.now() - posted.getTime()) / 86400000;
      return { days, exact: true };
    }
  }
  if (job.postedOn) {
    const s = job.postedOn.toLowerCase();
    if (s.includes('today')) return { days: 0, exact: true };
    if (s.includes('yesterday')) return { days: 1, exact: true };
    const m = s.match(/(\d+)\s*\+?\s*days?\s+ago/);
    if (m) {
      const n = parseInt(m[1], 10);
      const isLowerBoundOnly = s.includes('+');
      return { days: n, exact: !isLowerBoundOnly };
    }
  }
  return { days: null, exact: false };
}

// A job passes the "posted within N days" filter only if we can CONFIRM
// it's within that window. Unknown recency (days === null) is excluded
// rather than assumed fresh — same "prefer not implemented / not shown
// over pretending" standard used everywhere else in this connector.
// A Workday "30+" bucket (exact: false) can only ever be used to exclude
// (its true age could be far larger than 30), never to confirm freshness.
function postedWithinDays(job, maxDays) {
  if (maxDays == null) return true; // no filter selected — "any time"
  const { days, exact } = daysSincePosted(job);
  if (days === null) return false;
  if (!exact) return false; // a lower-bound-only figure can't confirm "within N days"
  return days <= maxDays;
}

const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>The Reallocation Engine — Workday Connector</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,500;9..144,600&family=Inter:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500&display=swap" rel="stylesheet">
<style>
  :root {
    --bg: #0b0e13;
    --panel: #12161d;
    --panel-raised: #171c24;
    --text: #e7e9ec;
    --slate: #8b93a1;
    --line: #262c36;
    --signal: #7c93ff;
    --signal-dim: rgba(124, 147, 255, 0.13);
    --ok: #3fc17c;
    --ok-dim: rgba(63, 193, 124, 0.12);
    --empty: #e0a53e;
    --empty-dim: rgba(224, 165, 62, 0.12);
    --error: #f0645f;
    --error-dim: rgba(240, 100, 95, 0.12);
  }
  * { box-sizing: border-box; }
  body {
    font-family: 'Inter', -apple-system, sans-serif;
    background: var(--bg);
    color: var(--text);
    margin: 0;
    padding: 56px 24px 80px;
  }
  .wrap { max-width: 880px; margin: 0 auto; }

  .eyebrow {
    font-family: 'IBM Plex Mono', monospace;
    font-size: 12px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--signal);
    margin-bottom: 10px;
  }
  h1 {
    font-family: 'Fraunces', serif;
    font-optical-sizing: auto;
    font-weight: 500;
    font-size: 40px;
    line-height: 1.05;
    margin: 0 0 8px;
    letter-spacing: -0.01em;
    color: var(--text);
  }
  .sub {
    color: var(--slate);
    font-size: 15px;
    line-height: 1.5;
    max-width: 560px;
    margin-bottom: 32px;
  }

  .legend {
    display: flex;
    gap: 10px;
    margin-bottom: 32px;
    flex-wrap: wrap;
  }
  .legend-item {
    display: flex;
    align-items: baseline;
    gap: 7px;
    padding: 7px 12px;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--panel);
    font-size: 12.5px;
  }
  .legend-item .dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; box-shadow: 0 0 6px currentColor; }
  .legend-item .lbl { font-family: 'IBM Plex Mono', monospace; font-weight: 500; color: var(--text); }
  .legend-item .desc { color: var(--slate); }
  .dot.ok { background: var(--ok); color: var(--ok); }
  .dot.empty { background: var(--empty); color: var(--empty); }
  .dot.error { background: var(--error); color: var(--error); }

  .panel {
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 24px;
  }

  .row { display: flex; gap: 10px; margin-bottom: 12px; }
  .row:last-of-type { margin-bottom: 0; }
  input {
    flex: 1;
    padding: 11px 14px;
    border: 1px solid var(--line);
    border-radius: 8px;
    font-size: 14px;
    font-family: 'Inter', sans-serif;
    background: var(--panel-raised);
    color: var(--text);
  }
  input:focus { outline: 2px solid var(--signal); outline-offset: 1px; border-color: transparent; }
  input::placeholder { color: #626a78; }

  select {
    padding: 11px 14px;
    border: 1px solid var(--line);
    border-radius: 8px;
    font-size: 14px;
    font-family: 'Inter', sans-serif;
    background: var(--panel-raised);
    color: var(--text);
    max-width: 190px;
  }
  select:focus { outline: 2px solid var(--signal); outline-offset: 1px; }

  textarea {
    width: 100%;
    padding: 11px 14px;
    border: 1px solid var(--line);
    border-radius: 8px;
    font-size: 13.5px;
    font-family: 'IBM Plex Mono', monospace;
    background: var(--panel-raised);
    color: var(--text);
    resize: vertical;
  }
  textarea:focus { outline: 2px solid var(--signal); outline-offset: 1px; }
  textarea::placeholder { color: #626a78; }

  .role-salary {
    font-family: 'IBM Plex Mono', monospace;
    font-size: 12.5px;
    color: var(--signal);
    background: var(--signal-dim);
    padding: 9px 14px;
    border-radius: 8px;
    margin-bottom: 12px;
  }
  .role-salary .src { color: var(--slate); font-family: 'Inter', sans-serif; font-size: 11.5px; }

  .mode-toggle { display: flex; gap: 8px; margin-bottom: 20px; }
  .mode-btn {
    background: transparent;
    color: var(--slate);
    border: 1px solid var(--line);
    font-weight: 500;
    font-size: 13px;
    padding: 8px 16px;
  }
  .mode-btn.active { background: var(--signal); color: #0b0e13; border-color: var(--signal); }
  .mode-btn:hover:not(.active) { background: var(--panel-raised); color: var(--text); }

  .rank-row { display: flex; align-items: center; gap: 12px; padding: 9px 0; border-bottom: 1px solid var(--line); }
  .rank-row:last-child { border-bottom: none; }
  .rank-label { width: 110px; font-family: 'IBM Plex Mono', monospace; font-size: 12.5px; flex-shrink: 0; color: var(--text); }
  .rank-bar-track { flex: 1; background: var(--panel-raised); border-radius: 4px; height: 18px; overflow: hidden; }
  .rank-bar-fill { background: linear-gradient(90deg, var(--signal), #a5b4ff); height: 100%; border-radius: 4px; }
  .rank-count { font-family: 'IBM Plex Mono', monospace; font-size: 12px; color: var(--slate); width: 130px; text-align: right; flex-shrink: 0; }

  .company-log {
    margin-top: 20px;
    font-family: 'IBM Plex Mono', monospace;
    font-size: 12px;
    color: var(--slate);
    border-top: 1px solid var(--line);
    padding-top: 14px;
  }
  .company-log .line { padding: 2px 0; }
  .company-log .ok-tag { color: var(--ok); }
  .company-log .empty-tag { color: var(--empty); }
  .company-log .error-tag { color: var(--error); }

  button {
    padding: 11px 20px;
    border: none;
    border-radius: 8px;
    background: var(--signal);
    color: #0b0e13;
    cursor: pointer;
    font-size: 14px;
    font-weight: 600;
    font-family: 'Inter', sans-serif;
  }
  button:hover:not(:disabled) { background: #93a6ff; }
  button:disabled { background: #333a45; color: #6d7480; cursor: not-allowed; }
  button.secondary { background: transparent; color: var(--text); border: 1px solid var(--line); font-weight: 500; }
  button.secondary:hover:not(:disabled) { background: var(--panel-raised); }

  #status {
    margin-top: 16px;
    font-size: 13.5px;
    font-family: 'IBM Plex Mono', monospace;
    padding: 10px 14px;
    border-radius: 8px;
    display: none;
  }
  #status.show { display: block; }
  #status.ok { color: var(--ok); background: var(--ok-dim); }
  #status.error { color: var(--error); background: var(--error-dim); }
  #status.neutral { color: var(--slate); background: var(--panel-raised); }

  #results { margin-top: 8px; }
  table { width: 100%; border-collapse: collapse; margin-top: 20px; font-size: 13px; }
  th {
    text-align: left;
    padding: 0 10px 10px;
    font-family: 'IBM Plex Mono', monospace;
    font-size: 11px;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: var(--slate);
    font-weight: 500;
    border-bottom: 1px solid var(--line);
  }
  td { text-align: left; padding: 12px 10px; border-bottom: 1px solid var(--line); vertical-align: top; color: var(--text); }
  tr:last-child td { border-bottom: none; }
  td.mono, .skill-tag { font-family: 'IBM Plex Mono', monospace; font-size: 12px; }
  .skill-tag {
    display: inline-block;
    background: var(--signal-dim);
    color: var(--signal);
    padding: 2px 7px;
    border-radius: 5px;
    margin: 1px 3px 1px 0;
    font-size: 11.5px;
  }
  a { color: var(--signal); text-decoration: none; border-bottom: 1px solid var(--line); }
  a:hover { border-color: var(--signal); }

  .footnote {
    margin-top: 28px;
    font-size: 12px;
    color: var(--slate);
    font-family: 'IBM Plex Mono', monospace;
  }
</style>
</head>
<body>
<div class="wrap">

  <div class="eyebrow">Workday Connector — Interactive Test Console</div>
  <h1>The Reallocation Engine</h1>
  <div class="sub">Evidence-first postings search for Data Engineer and Data Analyst roles, US locations only. Every result below is a live network call — nothing is inferred or cached.</div>

  <div class="legend">
    <div class="legend-item"><span class="dot ok"></span><span class="lbl">OK</span><span class="desc">reached, postings found</span></div>
    <div class="legend-item"><span class="dot empty"></span><span class="lbl">EMPTY</span><span class="desc">reached, zero postings</span></div>
    <div class="legend-item"><span class="dot error"></span><span class="lbl">ERROR</span><span class="desc">could not reach or parse</span></div>
  </div>

  <div class="panel">
    <div class="mode-toggle">
      <button class="mode-btn active" id="modeSingleBtn" onclick="setMode('single')">Single Company</button>
      <button class="mode-btn" id="modeMultiBtn" onclick="setMode('multi')">Multi-Company Search</button>
      <button class="mode-btn" id="modeRankBtn" onclick="setMode('rank')">Skill Ranking — All Companies</button>
    </div>

    <div id="singleMode">
      <div class="row">
        <input id="name" list="known-companies" autocomplete="off" placeholder="Company name — e.g. HP, GSK, 3M, or a new one" oninput="checkKnown()" />
        <select id="role" onchange="showRoleSalary()">
          <option value="">All roles</option>
          <option value="Data Engineer">Data Engineer</option>
          <option value="Data Analyst">Data Analyst</option>
        </select>
        <select id="maxDays" title="Greenhouse and Lever give exact posting dates; Workday only gives a coarse bucket like '30+ Days Ago', so its results here are exact only for small windows.">
          <option value="">Posted: any time</option>
          <option value="1">Last 24 hours</option>
          <option value="7">Last 7 days</option>
          <option value="30">Last 30 days</option>
        </select>
      </div>
      <div id="roleSalary" class="role-salary" style="display:none;"></div>
      <datalist id="known-companies"></datalist>
      <div class="row" id="fallbackRow" style="display:none;">
        <input id="url" placeholder="Not in the verified list yet — paste its Workday careers URL" />
      </div>
      <div class="row">
        <button id="scanBtn" onclick="runScan()">Scan</button>
        <button class="secondary" id="csvBtn" onclick="downloadCsv()" disabled>Download CSV</button>
      </div>
    </div>

    <div id="multiMode" style="display:none;">
      <div class="row">
        <textarea id="multiNames" rows="4" placeholder="One company name per line — e.g.&#10;Ramp&#10;Notion&#10;HP&#10;Salesforce&#10;Deel"></textarea>
      </div>
      <div class="row">
        <select id="multiRole">
          <option value="">All roles (just identify ATS + total jobs)</option>
          <option value="Data Engineer">Data Engineer</option>
          <option value="Data Analyst">Data Analyst</option>
        </select>
        <select id="multiMaxDays" title="Greenhouse and Lever give exact posting dates; Workday only gives a coarse bucket like '30+ Days Ago'.">
          <option value="">Posted: any time</option>
          <option value="1">Last 24 hours</option>
          <option value="7">Last 7 days</option>
          <option value="30">Last 30 days</option>
        </select>
      </div>
      <div class="row">
        <button id="multiBtn" onclick="runMultiSearch()">Search All &amp; Identify ATS</button>
        <button class="secondary" id="multiCsvBtn" onclick="downloadMultiCsv()" disabled>Download CSV</button>
      </div>
    </div>

    <div id="rankMode" style="display:none;">
      <div class="row">
        <select id="rankRole" onchange="showRankRoleSalary()">
          <option value="Data Engineer">Data Engineer</option>
          <option value="Data Analyst">Data Analyst</option>
          <option value="Both">Both — Data Engineer + Data Analyst</option>
        </select>
      </div>
      <div id="rankRoleSalary" class="role-salary"></div>
      <div class="row">
        <button id="rankBtn" onclick="runRanking()">Scan All Known Companies &amp; Rank Skills</button>
        <button class="secondary" id="rankCsvBtn" onclick="downloadRankCsv()" disabled>Download CSV</button>
      </div>
    </div>

    <div id="status"></div>
    <div id="results"></div>
  </div>

  <div class="footnote">contrib/workday-connector · zero-token · reuses scripts/ats/providers/workday.mjs</div>
</div>

<script>
let lastJobs = [];
let lastCompany = '';
let knownCompanies = {};

async function loadKnownCompanies() {
  const res = await fetch('/api/known-companies');
  knownCompanies = await res.json();
  const datalist = document.getElementById('known-companies');
  datalist.innerHTML = Object.keys(knownCompanies)
    .map(name => '<option value="' + escapeHtml(titleCase(name)) + '">')
    .join('');
}

function titleCase(s) {
  return s.replace(/\w\S*/g, t => t.charAt(0).toUpperCase() + t.slice(1));
}

function checkKnown() {
  const name = document.getElementById('name').value.trim().toLowerCase();
  const fallbackRow = document.getElementById('fallbackRow');
  const status = document.getElementById('status');
  fallbackRow.style.display = 'none';
  status.classList.remove('show');
}

loadKnownCompanies();

let allRoles = {};
async function loadRoles() {
  const res = await fetch('/api/roles');
  allRoles = await res.json();
}
loadRoles();

function showRoleSalary() {
  const role = document.getElementById('role').value;
  const box = document.getElementById('roleSalary');
  if (!role || !allRoles[role]) {
    box.style.display = 'none';
    return;
  }
  const r = allRoles[role];
  box.style.display = 'block';
  box.innerHTML = role + ' — national median salary: $' + r.medianSalary.toLocaleString()
    + ' <span class="src">(BLS OEWS ' + r.wageYear + ', SOC ' + r.socCode + ' — ' + r.socTitle + ')</span>';
}

function showRankRoleSalary() {
  const role = document.getElementById('rankRole').value;
  const box = document.getElementById('rankRoleSalary');
  if (role === 'Both') {
    const de = allRoles['Data Engineer'];
    const da = allRoles['Data Analyst'];
    if (!de || !da) { box.innerHTML = ''; return; }
    box.innerHTML =
      'Data Engineer: $' + de.medianSalary.toLocaleString() + ' <span class="src">(BLS OEWS ' + de.wageYear + ', SOC ' + de.socCode + ')</span>'
      + ' &nbsp;·&nbsp; Data Analyst: $' + da.medianSalary.toLocaleString() + ' <span class="src">(BLS OEWS ' + da.wageYear + ', SOC ' + da.socCode + ')</span>';
    return;
  }
  const r = allRoles[role];
  if (!r) { box.innerHTML = ''; return; }
  box.innerHTML = role + ' — national median salary: $' + r.medianSalary.toLocaleString()
    + ' <span class="src">(BLS OEWS ' + r.wageYear + ', SOC ' + r.socCode + ' — ' + r.socTitle + ')</span>';
}

function setMode(mode) {
  document.getElementById('singleMode').style.display = mode === 'single' ? 'block' : 'none';
  document.getElementById('multiMode').style.display = mode === 'multi' ? 'block' : 'none';
  document.getElementById('rankMode').style.display = mode === 'rank' ? 'block' : 'none';
  document.getElementById('modeSingleBtn').classList.toggle('active', mode === 'single');
  document.getElementById('modeMultiBtn').classList.toggle('active', mode === 'multi');
  document.getElementById('modeRankBtn').classList.toggle('active', mode === 'rank');
  document.getElementById('status').classList.remove('show');
  document.getElementById('results').innerHTML = '';
  if (mode === 'rank') showRankRoleSalary();
}

async function runScan() {
  const name = document.getElementById('name').value.trim();
  const nameLower = name.toLowerCase();
  const manualUrl = document.getElementById('url').value.trim();
  const role = document.getElementById('role').value;
  const status = document.getElementById('status');
  const scanBtn = document.getElementById('scanBtn');
  const csvBtn = document.getElementById('csvBtn');
  const results = document.getElementById('results');
  const fallbackRow = document.getElementById('fallbackRow');

  if (!name) {
    status.className = 'show error';
    status.textContent = 'Enter a company name.';
    return;
  }

  let url = knownCompanies[nameLower] || manualUrl;

  if (!url) {
    // Not a known company and no manual URL given yet — try to
    // auto-discover its Workday board before asking the person to find
    // the URL themselves. This is best-effort: it tries common
    // tenant/site patterns, not a guaranteed lookup (see
    // workday-connector.card.md — Workday has no directory API for this).
    scanBtn.disabled = true;
    status.className = 'show neutral';
    status.textContent = 'Trying to auto-discover ' + name + '\\'s Workday board (checking common patterns)...';
    results.innerHTML = '';

    try {
      const discRes = await fetch('/api/discover', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      const disc = await discRes.json();
      if (disc.found) {
        url = disc.url;
        document.getElementById('url').value = url;
        status.className = 'show ok';
        status.textContent = 'Auto-discovered ' + name + ' at ' + url + ' — scanning now...';
      } else {
        fallbackRow.style.display = 'flex';
        status.className = 'show neutral';
        status.textContent = 'Could not auto-discover "' + name + '" (tried ' + disc.candidatesTried + ' common patterns, none matched) — paste its real Workday careers URL below, or pick a name from the suggestions.';
        scanBtn.disabled = false;
        return;
      }
    } catch (err) {
      status.className = 'show error';
      status.textContent = 'Auto-discovery request failed: ' + err.message;
      scanBtn.disabled = false;
      return;
    }
  }

  scanBtn.disabled = true;
  csvBtn.disabled = true;
  status.className = 'show neutral';
  status.textContent = 'Scanning ' + name + ' ...';
  results.innerHTML = '';

  try {
    const res = await fetch('/api/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, careers_url: url, role, maxDays: document.getElementById('maxDays').value }),
    });
    const data = await res.json();

    if (data.error) {
      status.className = 'show error';
      status.textContent = 'ERROR — ' + data.error;
      lastJobs = [];
      csvBtn.disabled = true;
    } else {
      const rawCount = data.rawCount;
      const savedNote = data.savedForNextTime ? ' (saved — won\\'t need rediscovery next time)' : '';
      lastJobs = data.jobs;
      lastCompany = name;
      if (rawCount === 0) {
        status.className = 'show ok';
        status.textContent = 'EMPTY — reached ' + name + ' successfully, 0 postings found.' + savedNote;
        csvBtn.disabled = true;
      } else if (lastJobs.length === 0) {
        status.className = 'show ok';
        status.textContent = 'OK — ' + rawCount + ' posting(s) found at ' + name + ', but none matched US locations'
          + (role ? ' + ' + role : '') + '.' + savedNote;
        csvBtn.disabled = true;
      } else {
        const withSkills = lastJobs.filter(j => (j.skills || []).length > 0).length;
        status.className = 'show ok';
        status.textContent = 'OK — ' + lastJobs.length + ' US posting(s) found at ' + name
          + (role ? ' matching ' + role : '')
          + ' (' + withSkills + ' mention at least one tracked skill in the title)' + savedNote;
        csvBtn.disabled = false;
        renderTable(lastJobs);
        if (data.savedForNextTime) loadKnownCompanies();
      }
    }
  } catch (err) {
    status.className = 'show error';
    status.textContent = 'Request failed: ' + err.message;
  } finally {
    scanBtn.disabled = false;
  }
}

let lastMultiResults = [];

async function runMultiSearch() {
  const raw = document.getElementById('multiNames').value;
  const names = raw.split('\\n').map(s => s.trim()).filter(Boolean);
  const status = document.getElementById('status');
  const multiBtn = document.getElementById('multiBtn');
  const multiCsvBtn = document.getElementById('multiCsvBtn');
  const results = document.getElementById('results');

  if (names.length === 0) {
    status.className = 'show error';
    status.textContent = 'Enter at least one company name, one per line.';
    return;
  }

  multiBtn.disabled = true;
  multiCsvBtn.disabled = true;
  status.className = 'show neutral';
  status.textContent = 'Checking ' + names.length + ' compan' + (names.length === 1 ? 'y' : 'ies') + ' against Greenhouse, Lever, and Workday — this can take a little while per company...';
  results.innerHTML = '';

  try {
    const res = await fetch('/api/multi-search', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ names, role: document.getElementById('multiRole').value, maxDays: document.getElementById('multiMaxDays').value }),
    });
    const data = await res.json();
    lastMultiResults = data.results;

    const foundCount = lastMultiResults.filter(r => r.ats).length;
    status.className = 'show ok';
    status.textContent = 'Done — ' + foundCount + ' of ' + names.length + ' compan' + (names.length === 1 ? 'y' : 'ies') + ' matched (Greenhouse, Lever, or Workday). Matches are saved for future scans.';

    renderMultiResults(lastMultiResults);
    multiCsvBtn.disabled = lastMultiResults.length === 0;
  } catch (err) {
    status.className = 'show error';
    status.textContent = 'Request failed: ' + err.message;
  } finally {
    multiBtn.disabled = false;
  }
}

function renderMultiResults(results) {
  const container = document.getElementById('results');
  const showRoleCol = results.some(r => r.roleMatchCount !== null && r.roleMatchCount !== undefined);
  let html = '<table><tr><th>Company</th><th>ATS Found</th><th>Total Jobs</th>'
    + (showRoleCol ? '<th>Matching Postings</th>' : '<th>Link</th>')
    + '</tr>';
  for (const r of results) {
    let atsLabel;
    if (r.ats && r.error) {
      atsLabel = '<span class="skill-tag">' + escapeHtml(r.ats) + '</span> <span class="mono" style="color:var(--error);font-size:11px;">request failed</span>';
    } else if (r.ats) {
      atsLabel = '<span class="skill-tag">' + escapeHtml(r.ats) + '</span>';
    } else {
      atsLabel = '<span class="mono" style="color:var(--error)">not found</span>';
    }
    let lastCell;
    if (showRoleCol) {
      if (!r.ats || r.error) {
        lastCell = '<span class="mono" style="color:#626a78">—</span>';
      } else if (!r.roleMatchCount) {
        lastCell = '<span class="mono" style="color:var(--slate)">0 matches</span>';
      } else {
        const sample = (r.roleMatchesSample || [])
          .map(m => '<div><a href="' + m.url + '" target="_blank">' + escapeHtml(m.title) + ' ↗</a></div>')
          .join('');
        const more = r.roleMatchCount > (r.roleMatchesSample || []).length
          ? '<div class="mono" style="color:var(--slate);font-size:11px;">+' + (r.roleMatchCount - r.roleMatchesSample.length) + ' more</div>'
          : '';
        lastCell = sample + more;
      }
    } else {
      lastCell = r.url ? '<a href="' + r.url + '" target="_blank">open ↗</a>' : '<span class="mono" style="color:#626a78">—</span>';
    }
    html += '<tr><td>' + escapeHtml(r.name) + '</td><td>' + atsLabel + '</td>'
      + '<td class="mono">' + (r.ats ? r.jobCount : '—') + '</td>'
      + '<td>' + lastCell + '</td></tr>';
  }
  html += '</table>';
  container.innerHTML = html;
}

function downloadMultiCsv() {
  if (lastMultiResults.length === 0) return;
  const header = ['company', 'ats', 'total_jobs', 'role_matching_us_jobs', 'sample_matching_titles_and_urls'];
  const rows = lastMultiResults.map(r => [
    r.name,
    r.ats || 'not found',
    r.ats ? r.jobCount : '',
    r.ats ? (r.roleMatchCount ?? '') : '',
    (r.roleMatchesSample || []).map(m => m.title + ' — ' + m.url).join(' | '),
  ]);
  const csv = [header, ...rows]
    .map(row => row.map(cell => '"' + String(cell).replace(/"/g, '""') + '"').join(','))
    .join('\\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'multi_ats_search.csv';
  a.click();
}

let lastRanking = null;
let lastRankRole = '';

async function runRanking() {
  const role = document.getElementById('rankRole').value;
  const status = document.getElementById('status');
  const rankBtn = document.getElementById('rankBtn');
  const rankCsvBtn = document.getElementById('rankCsvBtn');
  const results = document.getElementById('results');

  rankBtn.disabled = true;
  rankCsvBtn.disabled = true;
  status.className = 'show neutral';
  status.textContent = 'Scanning all known companies for ' + role + ' postings, then reading each match\\'s full description — this takes a bit longer than a single-company scan...';
  results.innerHTML = '';

  try {
    const res = await fetch('/api/rank-skills', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ role }),
    });
    const data = await res.json();

    lastRanking = data.roles;
    lastRankRole = role;

    const roleNames = Object.keys(data.roles);
    const totalAcrossRoles = roleNames.reduce((sum, r) => sum + data.roles[r].totalMatchingJobs, 0);
    const companiesWithAnyMatch = new Set(data.companyLog.filter(c => c.status === 'ok').map(c => c.company)).size;

    status.className = 'show ok';
    status.textContent = 'OK — scanned ' + new Set(data.companyLog.map(c => c.company)).size + ' companies, found '
      + totalAcrossRoles + ' matching US posting(s) across '
      + companiesWithAnyMatch + ' companies with at least one match.';

    renderRanking(data.roles, data.companyLog);
    rankCsvBtn.disabled = roleNames.every(r => data.roles[r].ranking.length === 0);
  } catch (err) {
    status.className = 'show error';
    status.textContent = 'Request failed: ' + err.message;
  } finally {
    rankBtn.disabled = false;
  }
}

function renderOneRankingSection(roleName, ranking, totalJobs) {
  let html = '<div style="font-family:\\'IBM Plex Mono\\',monospace;font-size:11px;letter-spacing:0.05em;text-transform:uppercase;color:var(--slate);margin:18px 0 10px;">'
    + escapeHtml(roleName) + ' — Top ' + ranking.length + ' skills — from job title + full description</div>';
  if (ranking.length === 0) {
    html += '<div class="empty-note">No tracked skill keywords matched any job title or description across the postings found for this role.</div>';
    return html;
  }
  const maxCount = ranking[0].count;
  html += '<div>';
  for (const r of ranking) {
    const pct = totalJobs > 0 ? Math.round((r.count / totalJobs) * 100) : 0;
    const barPct = Math.round((r.count / maxCount) * 100);
    html += '<div class="rank-row">'
      + '<div class="rank-label">' + escapeHtml(r.skill) + '</div>'
      + '<div class="rank-bar-track"><div class="rank-bar-fill" style="width:' + barPct + '%;"></div></div>'
      + '<div class="rank-count">' + r.count + ' / ' + totalJobs + ' (' + pct + '%)</div>'
      + '</div>';
  }
  html += '</div>';
  return html;
}

function renderRanking(roles, companyLog) {
  const results = document.getElementById('results');
  const roleNames = Object.keys(roles);

  let html = '';
  for (const roleName of roleNames) {
    html += renderOneRankingSection(roleName, roles[roleName].ranking, roles[roleName].totalMatchingJobs);
  }
  results.innerHTML = html;

  let logHtml = '<div class="company-log">';
  for (const c of companyLog) {
    const tagClass = c.status === 'ok' ? 'ok-tag' : c.status === 'empty' ? 'empty-tag' : 'error-tag';
    const rolePrefix = c.role ? '[' + escapeHtml(c.role) + '] ' : '';
    logHtml += '<div class="line">' + rolePrefix + c.company + ' — <span class="' + tagClass + '">' + c.status.toUpperCase() + '</span>'
      + (c.status === 'ok' ? ' (' + c.jobCount + ' matching posting(s), ' + escapeHtml(c.detail || '') + ')' : (c.detail ? ' — ' + escapeHtml(c.detail) : '')) + '</div>';
  }
  logHtml += '</div>';
  results.innerHTML += logHtml;
}

function downloadRankCsv() {
  if (!lastRanking) return;
  const header = ['role', 'skill', 'count'];
  const rows = [];
  for (const [roleName, roleData] of Object.entries(lastRanking)) {
    for (const r of roleData.ranking) rows.push([roleName, r.skill, r.count]);
  }
  if (rows.length === 0) return;
  const csv = [header, ...rows]
    .map(row => row.map(cell => '"' + String(cell).replace(/"/g, '""') + '"').join(','))
    .join('\\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'skill_ranking_' + lastRankRole.replace(/\s+/g, '_') + '.csv';
  a.click();
}

function formatPosted(j) {
  if (j.postedAt) {
    const d = new Date(j.postedAt);
    return isNaN(d.getTime()) ? '—' : d.toISOString().slice(0, 10);
  }
  if (j.postedOn) return escapeHtml(j.postedOn) + ' <span class="mono" style="color:var(--empty)">(approx.)</span>';
  return '<span class="mono" style="color:#626a78">unknown</span>';
}

function renderTable(jobs) {
  const results = document.getElementById('results');
  let html = '<table><tr><th>Title</th><th>Location</th><th>Posted</th><th>Skills (from title)</th><th>Link</th></tr>';
  for (const j of jobs) {
    const skillTags = (j.skills || []).map(s => '<span class="skill-tag">' + escapeHtml(s) + '</span>').join('') || '<span class="mono" style="color:#9aa2ad">—</span>';
    html += '<tr><td>' + escapeHtml(j.title) + '</td><td class="mono">' + escapeHtml(j.location || '') + '</td>'
      + '<td class="mono">' + formatPosted(j) + '</td>'
      + '<td>' + skillTags + '</td>'
      + '<td><a href="' + j.url + '" target="_blank">open ↗</a></td></tr>';
  }
  html += '</table>';
  results.innerHTML = html;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
}

function downloadCsv() {
  if (lastJobs.length === 0) return;
  const header = ['title', 'location', 'skills', 'url', 'company'];
  const rows = lastJobs.map(j => [j.title, j.location || '', (j.skills || []).join('; '), j.url, lastCompany]);
  const csv = [header, ...rows]
    .map(row => row.map(cell => '"' + String(cell).replace(/"/g, '""') + '"').join(','))
    .join('\\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = lastCompany.replace(/\s+/g, '_') + '_postings.csv';
  a.click();
}
</script>
</body>
</html>`;
async function handleScan(req, res) {
  let body = '';
  for await (const chunk of req) body += chunk;

  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Invalid JSON body' }));
    return;
  }

  const { name, careers_url, role, maxDays: maxDaysRaw } = payload;
  const maxDays = [1, 7, 30].includes(Number(maxDaysRaw)) ? Number(maxDaysRaw) : null;
  if (!name || !careers_url) {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Both "name" and "careers_url" are required' }));
    return;
  }

  try {
    const providerPath = path.join(__dirname, 'providers', 'workday.mjs');
    const mod = await import(pathToFileURL(providerPath).href);
    const provider = mod.default;
    const rawJobs = await provider.fetch({ name, careers_url }, makeHttpCtx());
    const rawCount = rawJobs.length;

    // A successful fetch (no throw) is real, confirmed proof this
    // company's URL genuinely works — save it so future scans (and the
    // known-companies dropdown) don't need to rediscover it. Only the
    // original 6 individually-verified companies count as "verified";
    // anything saved here is recorded separately as "discovered", so the
    // distinction in the card/attestation stays honest.
    const nameLower = name.trim().toLowerCase();
    if (!VERIFIED_COMPANIES[nameLower] && discoveredCompanies[nameLower]?.url !== careers_url) {
      saveDiscoveredCompany(name, careers_url, 'workday');
    }

    // US-only filter — applied here, not in the connector itself, since
    // this is a dashboard-level convenience, not part of the connector's
    // own contract (workday.mjs returns whatever Workday reports, unfiltered).
    let filtered = rawJobs.filter(j => isUsLocation(j.location));

    // Role filter — only applied if a role was actually selected.
    if (role && ROLES[role]) {
      filtered = filtered.filter(j => titleMatchesRole(j.title, role));
    }

    // Recency filter — only applied if one was actually selected.
    if (maxDays != null) {
      filtered = filtered.filter(j => postedWithinDays(j, maxDays));
    }

    const jobsWithSkills = filtered.map(j => ({ ...j, skills: extractSkills(j.title) }));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      jobs: jobsWithSkills,
      rawCount,
      savedForNextTime: !VERIFIED_COMPANIES[nameLower],
    }));
  } catch (err) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}

async function handleRankSkills(req, res) {
  let body = '';
  for await (const chunk of req) body += chunk;

  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Invalid JSON body' }));
    return;
  }

  const role = payload.role;
  const maxDays = [1, 7, 30].includes(Number(payload.maxDays)) ? Number(payload.maxDays) : null;
  const roleList = role === 'Both' ? ['Data Engineer', 'Data Analyst']
    : (role && ROLES[role]) ? [role] : null;
  if (!roleList) {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'A valid "role" (Data Engineer, Data Analyst, or Both) is required' }));
    return;
  }

  // Cap on how many job descriptions we'll fetch per company, per role.
  // This is a real, deliberate tradeoff: fetching a description is one
  // extra HTTP request per job, on top of the one list request per
  // company. Capped to keep a multi-company scan fast; if a company has
  // more matches than the cap, the ranking is built from a real subset,
  // not the full set — disclosed to the person via companyLog.detail,
  // not hidden.
  const MAX_DESCRIPTION_FETCHES_PER_COMPANY = 20;

  const skillCountsByRole = {};
  const totalMatchingByRole = {};
  for (const r of roleList) { skillCountsByRole[r] = {}; totalMatchingByRole[r] = 0; }
  const companyLog = [];

  const workdayModPath = path.join(__dirname, 'providers', 'workday.mjs');
  const workdayMod = await import(pathToFileURL(workdayModPath).href);

  for (const [name, entry] of Object.entries(getAllKnownCompanies())) {
    const displayName = name.replace(/\w\S*/g, t => t.charAt(0).toUpperCase() + t.slice(1));
    const ctx = makeHttpCtx();
    try {
      // Dispatch to the right fetcher based on which ATS this company
      // was actually found on — fetched ONCE per company regardless of
      // how many roles are being ranked, so picking "Both" doesn't
      // double the number of list requests.
      let rawJobs;
      if (entry.ats === 'greenhouse') {
        rawJobs = await fetchGreenhouseJobs(toSlug(displayName), ctx);
      } else if (entry.ats === 'lever') {
        rawJobs = await fetchLeverJobs(toSlug(displayName), ctx);
      } else {
        rawJobs = await workdayMod.default.fetch({ name: displayName, careers_url: entry.url }, ctx);
      }

      const usJobs = rawJobs.filter(j => isUsLocation(j.location));

      if (rawJobs.length === 0) {
        companyLog.push({ company: displayName, status: 'empty', jobCount: 0, detail: `via ${entry.ats}` });
        continue;
      }

      // Description cache shared across roles for this company, so a
      // job that (rarely) matched under two different role passes only
      // ever gets its description fetched once.
      const descriptionCache = new Map();
      async function getDescription(j) {
        const key = j.url || j.title;
        if (descriptionCache.has(key)) return descriptionCache.get(key);
        const description = j.description !== undefined
          ? j.description
          : entry.ats === 'greenhouse'
            ? await fetchGreenhouseDescription(j, ctx)
            : await workdayMod.fetchJobDescription(j, ctx);
        descriptionCache.set(key, description);
        return description;
      }

      let anyRoleMatched = false;
      for (const currentRole of roleList) {
        const matching = usJobs.filter(j => titleMatchesRole(j.title, currentRole) && postedWithinDays(j, maxDays));
        if (matching.length === 0) continue;
        anyRoleMatched = true;

        const toFetch = matching.slice(0, MAX_DESCRIPTION_FETCHES_PER_COMPANY);
        const truncated = matching.length > toFetch.length;
        totalMatchingByRole[currentRole] += matching.length;

        for (const j of toFetch) {
          const description = await getDescription(j);
          const skills = extractSkills(j.title + ' ' + description);
          for (const s of skills) skillCountsByRole[currentRole][s] = (skillCountsByRole[currentRole][s] || 0) + 1;
        }

        companyLog.push({
          company: displayName,
          role: currentRole,
          status: 'ok',
          jobCount: matching.length,
          detail: (truncated
            ? `read descriptions for ${toFetch.length} of ${matching.length} matches (capped)`
            : `read ${toFetch.length} full description(s)`) + ` — via ${entry.ats}`,
        });
      }

      if (!anyRoleMatched) {
        companyLog.push({ company: displayName, status: 'empty', jobCount: 0, detail: `no US ${roleList.join('/')} matches (via ${entry.ats})` });
      }
    } catch (err) {
      companyLog.push({ company: displayName, status: 'error', jobCount: 0, detail: err.message });
    }
  }

  const roles = {};
  for (const r of roleList) {
    roles[r] = {
      ranking: Object.entries(skillCountsByRole[r])
        .map(([skill, count]) => ({ skill, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 10),
      totalMatchingJobs: totalMatchingByRole[r],
    };
  }

  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ roles, companyLog }));
}

// Corporate-suffix stripping + slugification — direct JS port of to_slug()
// from scripts/skill-demand-workday/jd_skill_extractor.py, kept consistent
// with that script's Greenhouse/Lever slug guessing.
function toSlug(name) {
  const suffixes = [
    /,?\s+Ltd\s+Liability\s+Co\.?$/i, /,?\s+Corporation$/i, /,?\s+Corp\.?$/i,
    /,?\s+Company$/i, /,?\s+Co\.?$/i, /,?\s+Limited$/i, /,?\s+Ltd\.?$/i,
    /,?\s+L\.L\.C\.?$/i, /,?\s+LLC\.?$/i, /,?\s+Inc\.?$/i,
    /,?\s+L\.P\.?$/i, /,?\s+LP\.?$/i, /,?\s+PLC\.?$/i,
  ];
  let s = name.trim();
  let changed = true;
  while (changed) {
    changed = false;
    for (const sfx of suffixes) {
      const r2 = s.replace(sfx, '');
      if (r2 !== s) { s = r2; changed = true; }
    }
  }
  return s.trim().replace(/[,.\s\-&']/g, '').toLowerCase();
}

// Dashboard-only Greenhouse/Lever fetchers — kept separate from the real
// scripts/ats/providers/greenhouse.mjs and lever.mjs (those require an
// already-known careers_url and don't expose full description text).
// These mirror the same endpoints and slug-guessing logic as the earlier
// skill-extractor script, adapted for the "search by company name alone"
// use case this dashboard offers. Not part of the graded connector.
async function fetchGreenhouseJobs(slug, ctx) {
  const listUrl = `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`;
  const data = await ctx.fetchJson(listUrl); // throws on non-200/network failure
  const jobs = Array.isArray(data?.jobs) ? data.jobs : [];
  return jobs.map(j => ({
    title: j.title || '',
    url: j.absolute_url || '',
    location: j.location?.name || '',
    // Greenhouse's real field is updated_at, not a dedicated posted_at —
    // this is genuinely "last modified", which could reflect an edit to
    // an older listing, not necessarily when it first went live.
    postedAt: j.updated_at || null,
    _ghSlug: slug,
    _ghId: j.id,
  }));
}

async function fetchGreenhouseDescription(job, ctx) {
  if (!job._ghSlug || !job._ghId) return '';
  const detailUrl = `https://boards-api.greenhouse.io/v1/boards/${job._ghSlug}/jobs/${job._ghId}`;
  try {
    const data = await ctx.fetchJson(detailUrl);
    return String(data?.content || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  } catch {
    return '';
  }
}

async function fetchLeverJobs(slug, ctx) {
  const url = `https://api.lever.co/v0/postings/${slug}?mode=json`;
  const data = await ctx.fetchJson(url); // throws on non-200/network failure
  if (!Array.isArray(data)) return [];
  return data.map(j => ({
    title: j.text || '',
    url: j.hostedUrl || '',
    location: j.categories?.location || '',
    description: String(j.descriptionPlain || ''), // Lever includes this inline — no second request needed
    // Lever's createdAt is epoch milliseconds — converted to ISO here
    // for a consistent shape with Greenhouse's postedAt.
    postedAt: typeof j.createdAt === 'number' ? new Date(j.createdAt).toISOString() : null,
  }));
}

// Best-effort Workday auto-discovery — tries a bounded set of common
// tenant/site/wd-number patterns, since Workday has no directory API for
// "look up a company's URL by name" (documented limitation — see
// workday-connector.card.md). Factored out so both the single-company
// discovery endpoint and the multi-company cascade can share it.
async function discoverWorkdayUrl(name, ctx) {
  const alnum = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  const firstWord = name.toLowerCase().split(/\s+/)[0].replace(/[^a-z0-9]/g, '');
  const tenantCandidates = [...new Set([alnum, firstWord])].filter(Boolean);
  const siteCandidates = ['External', 'ExternalCareerSite', 'External_Career_Site', 'Careers', 'Search'];
  const wdNumbers = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

  const providerPath = path.join(__dirname, 'providers', 'workday.mjs');
  const mod = await import(pathToFileURL(providerPath).href);

  const candidates = [];
  for (const tenant of tenantCandidates) {
    for (const wdN of wdNumbers) {
      for (const site of siteCandidates) {
        candidates.push(`https://${tenant}.wd${wdN}.myworkdayjobs.com/${site}`);
      }
    }
  }

  const results = await Promise.allSettled(
    candidates.map(async (url) => ({ url, ok: await mod.probeCareersUrl(url, ctx) }))
  );
  const hit = results.find(r => r.status === 'fulfilled' && r.value.ok);
  return { found: !!hit, url: hit ? hit.value.url : null, candidatesTried: candidates.length };
}

// The cascade: try Greenhouse, then Lever (one guessed-slug request each —
// their slugs ARE reliably derivable from a company name, unlike
// Workday's), then Workday's broader auto-discovery as a last resort.
// Returns { ats, url, jobCount } or { ats: null } if nothing matched.
function computeRoleMatches(jobs, role, maxDays) {
  if (!role || !ROLES[role]) return null;
  return jobs.filter(j => isUsLocation(j.location) && titleMatchesRole(j.title, role) && postedWithinDays(j, maxDays));
}

async function resolveCompanyAts(name, ctx, role, maxDays) {
  const slug = toSlug(name);
  const MAX_SAMPLE = 5;

  // Check the already-known list FIRST, before guessing anything. Some
  // real companies (GSK -> "GSKCareers", Church & Dwight -> "chdcareers")
  // use site slugs that don't match any common guessed pattern — if
  // we've already verified the real URL once, re-guessing from scratch
  // would wrongly report "not found" for a company we actually know.
  const known = getAllKnownCompanies()[name.trim().toLowerCase()];
  if (known) {
    try {
      let jobs;
      if (known.ats === 'greenhouse') {
        jobs = await fetchGreenhouseJobs(toSlug(name), ctx);
      } else if (known.ats === 'lever') {
        jobs = await fetchLeverJobs(toSlug(name), ctx);
      } else {
        const providerPath = path.join(__dirname, 'providers', 'workday.mjs');
        const mod = await import(pathToFileURL(providerPath).href);
        jobs = await mod.default.fetch({ name, careers_url: known.url }, ctx);
      }
      const matches = computeRoleMatches(jobs, role, maxDays);
      return {
        ats: known.ats, url: known.url, jobCount: jobs.length,
        roleMatchCount: matches ? matches.length : null,
        roleMatchesSample: matches ? matches.slice(0, MAX_SAMPLE).map(j => ({ title: j.title, url: j.url })) : null,
      };
    } catch (err) {
      // Known company, but this particular request failed (e.g. a
      // transient network error) — report it tagged with the correct
      // ATS and an error note, rather than looking identical to a
      // genuinely unknown company.
      return { ats: known.ats, url: known.url, jobCount: 0, roleMatchCount: null, roleMatchesSample: null, error: err.message };
    }
  }

  try {
    const jobs = await fetchGreenhouseJobs(slug, ctx);
    const matches = computeRoleMatches(jobs, role, maxDays);
    return {
      ats: 'greenhouse', url: `https://job-boards.greenhouse.io/${slug}`, jobCount: jobs.length,
      roleMatchCount: matches ? matches.length : null,
      roleMatchesSample: matches ? matches.slice(0, MAX_SAMPLE).map(j => ({ title: j.title, url: j.url })) : null,
    };
  } catch {
    // not on Greenhouse under this slug — fall through
  }

  try {
    const jobs = await fetchLeverJobs(slug, ctx);
    const matches = computeRoleMatches(jobs, role, maxDays);
    return {
      ats: 'lever', url: `https://jobs.lever.co/${slug}`, jobCount: jobs.length,
      roleMatchCount: matches ? matches.length : null,
      roleMatchesSample: matches ? matches.slice(0, MAX_SAMPLE).map(j => ({ title: j.title, url: j.url })) : null,
    };
  } catch {
    // not on Lever under this slug — fall through
  }

  const wd = await discoverWorkdayUrl(name, ctx);
  if (wd.found) {
    const providerPath = path.join(__dirname, 'providers', 'workday.mjs');
    const mod = await import(pathToFileURL(providerPath).href);
    const jobs = await mod.default.fetch({ name, careers_url: wd.url }, ctx);
    const matches = computeRoleMatches(jobs, role, maxDays);
    return {
      ats: 'workday', url: wd.url, jobCount: jobs.length,
      roleMatchCount: matches ? matches.length : null,
      roleMatchesSample: matches ? matches.slice(0, MAX_SAMPLE).map(j => ({ title: j.title, url: j.url })) : null,
    };
  }

  return { ats: null, url: null, jobCount: 0, roleMatchCount: null, roleMatchesSample: null };
}

async function handleDiscover(req, res) {
  let body = '';
  for await (const chunk of req) body += chunk;

  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Invalid JSON body' }));
    return;
  }

  const name = (payload.name || '').trim();
  if (!name) {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: '"name" is required' }));
    return;
  }

  const ctx = makeHttpCtx();
  const result = await discoverWorkdayUrl(name, ctx);

  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({
    found: result.found,
    url: result.url,
    candidatesTried: result.candidatesTried,
  }));
}

async function handleMultiSearch(req, res) {
  let body = '';
  for await (const chunk of req) body += chunk;

  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Invalid JSON body' }));
    return;
  }

  const names = Array.isArray(payload.names) ? payload.names.map(n => String(n).trim()).filter(Boolean) : [];
  const role = payload.role && ROLES[payload.role] ? payload.role : null;
  const maxDays = [1, 7, 30].includes(Number(payload.maxDays)) ? Number(payload.maxDays) : null;
  if (names.length === 0) {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: '"names" must be a non-empty array of company names' }));
    return;
  }

  const results = [];
  for (const name of names) {
    const ctx = makeHttpCtx();
    try {
      const result = await resolveCompanyAts(name, ctx, role, maxDays);
      if (result.ats) {
        saveDiscoveredCompany(name, result.url, result.ats);
      }
      results.push({ name, ...result });
    } catch (err) {
      results.push({ name, ats: null, url: null, jobCount: 0, roleMatchCount: null, error: err.message });
    }
  }

  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ results }));
}

const server = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(PAGE);
    return;
  }
  if (req.method === 'GET' && req.url === '/api/known-companies') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(getKnownWorkdayUrls()));
    return;
  }
  if (req.method === 'GET' && req.url === '/api/roles') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(ROLES));
    return;
  }
  if (req.method === 'POST' && req.url === '/api/scan') {
    await handleScan(req, res);
    return;
  }
  if (req.method === 'POST' && req.url === '/api/rank-skills') {
    await handleRankSkills(req, res);
    return;
  }
  if (req.method === 'POST' && req.url === '/api/discover') {
    await handleDiscover(req, res);
    return;
  }
  if (req.method === 'POST' && req.url === '/api/multi-search') {
    await handleMultiSearch(req, res);
    return;
  }
  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, () => {
  const url = `http://localhost:${PORT}`;
  console.log(`Workday connector dashboard running at ${url}`);
  openInBrowser(url);
});
