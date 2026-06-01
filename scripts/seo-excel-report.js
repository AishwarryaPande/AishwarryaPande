'use strict';
// Reads test-results/seo-csv-report.json and writes test-results/seo-audit-report.xlsx
// Multi-sheet format matching the UOF QA Content Audit Excel style.

const XLSX = require('xlsx');
const fs   = require('fs');
const path = require('path');

const REPORT_JSON = path.join(process.cwd(), 'test-results', 'seo-csv-report.json');
const XLSX_OUT    = path.join(process.cwd(), 'test-results', 'seo-audit-report.xlsx');

if (!fs.existsSync(REPORT_JSON)) {
  console.error('Report JSON not found. Run "npm run test:seo-csv" first.');
  process.exit(1);
}

const report  = JSON.parse(fs.readFileSync(REPORT_JSON, 'utf-8'));
const { summary, results } = report;

const wb = XLSX.utils.book_new();

// ── helpers ───────────────────────────────────────────────────────────────────

function sheet(data, name) {
  const ws = XLSX.utils.aoa_to_sheet(data);
  // Auto-size columns
  const ncols = Math.max(...data.map(r => r.length));
  ws['!cols'] = Array.from({ length: ncols }, (_, C) => {
    let max = 12;
    data.forEach(row => {
      const v = row[C];
      if (v != null) max = Math.min(100, Math.max(max, String(v).length + 2));
    });
    return { wch: max };
  });
  XLSX.utils.book_append_sheet(wb, ws, name);
}

const ts = new Date(report.generatedAt).toLocaleString('en-US', {
  month: '2-digit', day: '2-digit', year: 'numeric',
  hour: '2-digit', minute: '2-digit',
});

// ── Sheet 1 — Executive Summary ───────────────────────────────────────────────

const catRows = Object.entries(summary.byCategory)
  .sort((a, b) => b[1].fail - a[1].fail)
  .map(([cat, s]) => [cat, s.pass, s.fail, s.warn, s.pass + s.fail + s.warn]);

sheet([
  ['University of Findlay — SEO Audit Report', '', '', '', ''],
  [`Generated: ${ts}  |  Source: ${path.basename(report.csvSource)}`, '', '', '', ''],
  [],
  ['OVERVIEW', '', '', '', ''],
  ['URLs Audited', 'Total Checks', 'Passed', 'Failed', 'Warnings'],
  [summary.totalUrls, summary.totalChecks, summary.totalPassed, summary.totalFailed, summary.totalWarnings],
  [],
  ['CATEGORY BREAKDOWN', '', '', '', ''],
  ['Category', 'Pass', 'Fail', 'Warn', 'Total'],
  ...catRows,
  [],
  ['* Twitter card checks have been excluded from this report.', '', '', '', ''],
], 'Executive Summary');

// ── Sheet 2 — Fails ───────────────────────────────────────────────────────────

const failRows = [['URL', 'Category', 'Check', 'Message', 'Value', 'HTTP Status', 'Response Time (ms)']];
for (const r of results) {
  for (const c of r.checks) {
    if (c.status !== 'fail') continue;
    failRows.push([r.url, c.category, c.check, c.message, c.value ?? '', r.httpStatus, r.responseTimeMs]);
  }
}
sheet(failRows, 'Fails');

// ── Sheet 3 — Warnings ───────────────────────────────────────────────────────

const warnRows = [['URL', 'Category', 'Check', 'Message', 'Value', 'HTTP Status', 'Response Time (ms)']];
for (const r of results) {
  for (const c of r.checks) {
    if (c.status !== 'warn') continue;
    warnRows.push([r.url, c.category, c.check, c.message, c.value ?? '', r.httpStatus, r.responseTimeMs]);
  }
}
sheet(warnRows, 'Warnings');

// ── Sheet 4 — Page Summary ────────────────────────────────────────────────────

const pageRows = [['Page URL', 'HTTP Status', 'Response Time (ms)', 'Pass', 'Fail', 'Warn', 'Status']];
for (const r of results) {
  const realFails = r.checks.filter(c => c.status === 'fail').length;
  const realWarns = r.checks.filter(c => c.status === 'warn').length;
  const status = realFails > 0 ? '❌ Has issues' : realWarns > 0 ? '⚠️ Has warnings' : '✅ Clean';
  pageRows.push([r.url, r.httpStatus, r.responseTimeMs, r.passCount, realFails, realWarns, status]);
}
sheet(pageRows, 'Page Summary');

// ── Sheet 5 — Internal Links Issues ──────────────────────────────────────────

const linkRows = [['Page URL', 'Issue Type', 'Total Links on Page', 'Links Checked', 'Issue Count', 'Problem URLs']];
for (const r of results) {
  for (const c of r.checks) {
    if (!['internal-links-broken', 'internal-links-redirect'].includes(c.check)) continue;
    if (c.status === 'pass') continue;
    const type   = c.check === 'internal-links-broken' ? 'Broken Link (4xx)' : 'Redirecting Link (3xx)';
    const mTotal = c.message.match(/(\d+)\/(\d+)/);
    const total  = mTotal ? mTotal[2] : '';
    const checked = mTotal ? mTotal[1] : '';
    const count  = c.value ? c.value.split('\n').filter(Boolean).length : 0;
    linkRows.push([r.url, type, total, checked, count, c.value ?? '']);
  }
}
sheet(linkRows, 'Internal Links');

// ── Sheet 6 — Action List (fully data-driven) ────────────────────────────────

const count = (check, status = 'fail') =>
  results.filter(r => r.checks.some(c => c.check === check && c.status === status)).length;

// Collect top redirecting internal links and their page counts
const redirFreq = {};
for (const r of results) {
  const c = r.checks.find(c => c.check === 'internal-links-redirect' && c.status === 'warn');
  if (!c || !c.value) continue;
  for (const link of c.value.split('\n').filter(Boolean)) {
    redirFreq[link] = (redirFreq[link] || 0) + 1;
  }
}
const topRedirs = Object.entries(redirFreq).sort((a, b) => b[1] - a[1]).slice(0, 5);

const actions = [];
let priority = 1;

// Canonical
const canonFail = count('canonical-presence');
if (canonFail > 0) actions.push([priority++, `Missing canonical tag (${canonFail} pages)`, canonFail,
  'Add self-referencing canonical <link> tag to all pages']);

// Robots noindex
const robotsFail = count('robots-meta-noindex') + count('x-robots-noindex');
if (robotsFail > 0) actions.push([priority++, `Pages with noindex set (${robotsFail} pages)`, robotsFail,
  'Remove noindex from meta robots / X-Robots-Tag on all live pages immediately']);

// URL redirects
const urlRedirFail = count('url-redirect', 'warn');
if (urlRedirFail > 0) actions.push([priority++, `URLs in sitemap that redirect (${urlRedirFail} pages)`, urlRedirFail,
  'Update sitemap and internal links to use the final canonical URL — see Redirects column']);

// Top redirecting internal links
for (const [url, n] of topRedirs) {
  actions.push([priority++, `Internal link redirects: ${url}`, n,
    'Update all hrefs pointing to this URL to use the final destination URL']);
}

// Broken internal links
const brokenFail = count('internal-links-broken');
if (brokenFail > 0) actions.push([priority++, `Pages with broken internal links (${brokenFail} pages)`, brokenFail,
  'Fix or remove 4xx hrefs — see Internal Links sheet for exact broken URLs']);

// Missing meta description
const descFail = count('meta-desc-presence');
if (descFail > 0) actions.push([priority++, `Missing meta description (${descFail} pages)`, descFail,
  'Add a unique 50–160 char meta description to each page']);

// Description length
const descLen = count('meta-desc-length');
if (descLen > 0) actions.push([priority++, `Meta description length outside 50–160 chars (${descLen} pages)`, descLen,
  'Trim or expand meta descriptions to the 50–160 char target range']);

// Title
const titleFail = count('title-presence');
if (titleFail > 0) actions.push([priority++, `Missing page title (${titleFail} pages)`, titleFail,
  'Add <title> tag to all pages']);
const titleLen = count('title-length');
if (titleLen > 0) actions.push([priority++, `Title length outside 10–70 chars (${titleLen} pages)`, titleLen,
  'Rewrite titles to fit within 10–70 characters for SERP display']);

// H1
const h1Fail = count('h1-count');
if (h1Fail > 0) actions.push([priority++, `H1 count ≠ 1 (${h1Fail} pages)`, h1Fail,
  'Ensure exactly one H1 per page; remove extras or promote missing H1']);

// OG image
const ogImgWarn = count('og-image', 'warn');
if (ogImgWarn > 0) actions.push([priority++, `Missing og:image (${ogImgWarn} pages)`, ogImgWarn,
  'Set og:image on all pages for social sharing previews']);

// HTTP errors
const httpFail = count('http-status');
if (httpFail > 0) actions.push([priority++, `Non-200 HTTP status (${httpFail} pages)`, httpFail,
  'Investigate and fix pages returning 4xx/5xx — likely need redirects or content restoration']);

const actionData = [
  ['Dev Action List — Prioritized Fix Plan', '', '', ''],
  ['Priority', 'Issue', 'Affected Pages', 'Suggested Action'],
  ...actions,
];
sheet(actionData, 'Action List');

// ── write ─────────────────────────────────────────────────────────────────────

XLSX.writeFile(wb, XLSX_OUT);
console.log(`Excel report → ${XLSX_OUT}`);
console.log(`Sheets: Executive Summary | Fails (${failRows.length - 1}) | Warnings (${warnRows.length - 1}) | Page Summary (${pageRows.length - 1}) | Internal Links (${linkRows.length - 1}) | Action List`);
