// Reads test-results/seo-csv-report.json and generates:
//   test-results/seo-csv-report.html  — rich visual report
//   test-results/seo-csv-issues.csv   — flat CSV of all issues for spreadsheets
'use strict';

const fs = require('fs');
const path = require('path');

const REPORT_JSON = path.join(process.cwd(), 'test-results', 'seo-csv-report.json');
const HTML_OUT    = path.join(process.cwd(), 'test-results', 'seo-csv-report.html');
const CSV_OUT     = path.join(process.cwd(), 'test-results', 'seo-csv-issues.csv');

if (!fs.existsSync(REPORT_JSON)) {
  console.error(`Report JSON not found: ${REPORT_JSON}`);
  console.error('Run "npm run test:seo-csv" first to generate it.');
  process.exit(1);
}

const report = JSON.parse(fs.readFileSync(REPORT_JSON, 'utf-8'));

// ── HTML helpers ──────────────────────────────────────────────────────────────

const esc = s =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const badge = status =>
  `<span class="badge ${esc(status)}">${esc(status)}</span>`;

const pct = (n, total) =>
  total === 0 ? '—' : `${Math.round((n / total) * 100)}%`;

// ── Category breakdown table ──────────────────────────────────────────────────

const categoryRows = Object.entries(report.summary.byCategory)
  .sort((a, b) => b[1].fail - a[1].fail)
  .map(([cat, s]) => {
    const total = s.pass + s.fail + s.warn;
    const failClass = s.fail > 0 ? 'style="color:var(--fail)"' : '';
    const warnClass = s.warn > 0 ? 'style="color:var(--warn)"' : '';
    return `<tr>
      <td><strong>${esc(cat)}</strong></td>
      <td style="color:var(--pass)">${s.pass}</td>
      <td ${failClass}>${s.fail || '—'}</td>
      <td ${warnClass}>${s.warn || '—'}</td>
      <td>${total}</td>
      <td>
        <div class="bar-wrap">
          <div class="bar pass-bar" style="width:${pct(s.pass, total)}"></div>
          <div class="bar fail-bar" style="width:${pct(s.fail, total)}"></div>
          <div class="bar warn-bar" style="width:${pct(s.warn, total)}"></div>
        </div>
      </td>
    </tr>`;
  })
  .join('\n');

// ── Per-URL sections ──────────────────────────────────────────────────────────

const urlSections = report.results
  .map(r => {
    const statusBadge = r.httpStatus === 200
      ? `<span class="badge pass">${r.httpStatus}</span>`
      : `<span class="badge fail">${r.httpStatus}</span>`;

    const checkRows = r.checks
      .map(c => `<tr class="row-${c.status}">
        <td>${esc(c.category)}</td>
        <td><code>${esc(c.check)}</code></td>
        <td>${badge(c.status)}</td>
        <td>${esc(c.message)}</td>
        <td class="val-cell">${esc(c.value ?? '')}</td>
      </tr>`)
      .join('\n');

    const summaryLabel = r.name !== r.url
      ? `<span class="url-name">${esc(r.name)}</span>`
      : '';

    const failBadge = r.failCount > 0 ? `<span class="badge fail">${r.failCount} fail</span>` : '';
    const passBadge = r.passCount > 0 ? `<span class="badge pass">${r.passCount} pass</span>` : '';
    const warnBadge = r.warnCount > 0 ? `<span class="badge warn">${r.warnCount} warn</span>` : '';
    const errorNote = r.error ? `<p class="error-note">${esc(r.error)}</p>` : '';

    return `<details ${r.failCount > 0 ? 'open' : ''}>
  <summary>
    <span class="url-text">${esc(r.url)}</span>
    ${summaryLabel}
    ${statusBadge}
    <span class="timing">${r.responseTimeMs}ms</span>
    ${failBadge}${passBadge}${warnBadge}
  </summary>
  <div class="details-inner">
    ${errorNote}
    <table>
      <thead><tr>
        <th>Category</th><th>Check</th><th>Status</th>
        <th>Message</th><th>Value</th>
      </tr></thead>
      <tbody>${checkRows}</tbody>
    </table>
  </div>
</details>`;
  })
  .join('\n');

// ── Full HTML ─────────────────────────────────────────────────────────────────

const { summary } = report;
const overallClass = summary.totalFailed === 0 ? 'pass' : 'fail';

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>SEO Audit Report</title>
<style>
:root {
  --pass:    #16a34a;
  --fail:    #dc2626;
  --warn:    #d97706;
  --pass-bg: #f0fdf4;
  --fail-bg: #fef2f2;
  --warn-bg: #fffbeb;
  --border:  #e5e7eb;
  --muted:   #6b7280;
}
*, *::before, *::after { box-sizing: border-box; }
body { font-family: system-ui, -apple-system, sans-serif; margin: 0; padding: 2rem; color: #1f2937; max-width: 1100px; margin-inline: auto; background: #f9fafb; }
h1 { font-size: 1.75rem; margin-bottom: 0.25rem; }
h2 { font-size: 1.125rem; margin: 2rem 0 0.75rem; color: #374151; }
.meta { color: var(--muted); font-size: 0.8rem; margin-bottom: 2rem; }
.meta a { color: inherit; }

/* cards */
.cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 1rem; margin-bottom: 2rem; }
.card { border-radius: 0.75rem; padding: 1rem 1.25rem; background: #fff; border: 1px solid var(--border); }
.card .value { font-size: 2rem; font-weight: 700; line-height: 1; }
.card .label { font-size: 0.7rem; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); margin-top: 0.25rem; }
.card.pass .value { color: var(--pass); }
.card.fail .value { color: var(--fail); }
.card.warn .value { color: var(--warn); }

/* tables */
table { width: 100%; border-collapse: collapse; background: #fff; border-radius: 0.5rem; overflow: hidden; border: 1px solid var(--border); font-size: 0.84rem; }
th { background: #f3f4f6; text-align: left; padding: 0.5rem 0.875rem; font-size: 0.7rem; text-transform: uppercase; letter-spacing: 0.06em; color: #4b5563; white-space: nowrap; }
td { padding: 0.45rem 0.875rem; border-bottom: 1px solid var(--border); vertical-align: top; }
tr:last-child td { border-bottom: none; }
.val-cell { font-family: monospace; font-size: 0.78rem; word-break: break-all; max-width: 260px; color: #374151; }

/* status row tinting */
.row-fail td:nth-child(3), .row-fail td:nth-child(4) { color: var(--fail); }
.row-warn td:nth-child(3), .row-warn td:nth-child(4) { color: var(--warn); }

/* badges */
.badge { display: inline-block; padding: 0.1rem 0.45rem; border-radius: 9999px; font-size: 0.7rem; font-weight: 700; white-space: nowrap; }
.badge.pass { background: var(--pass-bg); color: var(--pass); border: 1px solid #bbf7d0; }
.badge.fail { background: var(--fail-bg); color: var(--fail); border: 1px solid #fecaca; }
.badge.warn { background: var(--warn-bg); color: var(--warn); border: 1px solid #fde68a; }

/* bar chart */
.bar-wrap { display: flex; height: 8px; border-radius: 4px; overflow: hidden; background: var(--border); min-width: 80px; }
.bar { height: 100%; }
.pass-bar { background: var(--pass); }
.fail-bar { background: var(--fail); }
.warn-bar { background: var(--warn); }

/* URL details */
details { background: #fff; border: 1px solid var(--border); border-radius: 0.75rem; margin-bottom: 0.75rem; overflow: hidden; }
details[open] { border-color: #d1d5db; box-shadow: 0 1px 4px rgba(0,0,0,0.06); }
summary { padding: 0.875rem 1rem; cursor: pointer; display: flex; align-items: center; flex-wrap: wrap; gap: 0.5rem; background: #fafafa; list-style: none; }
summary::-webkit-details-marker { display: none; }
summary::before { content: '▶'; font-size: 0.65rem; color: var(--muted); transition: transform 0.15s; flex-shrink: 0; }
details[open] summary::before { transform: rotate(90deg); }
.url-text { font-family: monospace; font-size: 0.8rem; flex: 1 1 200px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #1f2937; }
.url-name { font-size: 0.8rem; color: var(--muted); }
.timing { font-size: 0.75rem; color: var(--muted); }
.details-inner { padding: 1rem; }
.error-note { color: var(--fail); font-size: 0.875rem; margin: 0 0 1rem; }

code { background: #f3f4f6; padding: 0.1rem 0.3rem; border-radius: 0.25rem; font-size: 0.78rem; }

.score-bar { height: 6px; border-radius: 3px; overflow: hidden; background: var(--border); display: inline-flex; width: 120px; vertical-align: middle; margin-left: 0.5rem; }

@media (max-width: 600px) {
  body { padding: 1rem; }
  .cards { grid-template-columns: repeat(2, 1fr); }
}
@media print {
  body { background: #fff; }
  details { page-break-inside: avoid; }
}
</style>
</head>
<body>

<h1>SEO Audit Report</h1>
<p class="meta">
  Generated: ${esc(report.generatedAt)} &nbsp;|&nbsp;
  Source: <code>${esc(path.basename(report.csvSource))}</code>
</p>

<div class="cards">
  <div class="card">
    <div class="value">${summary.totalUrls}</div>
    <div class="label">URLs Audited</div>
  </div>
  <div class="card">
    <div class="value">${summary.totalChecks}</div>
    <div class="label">Total Checks</div>
  </div>
  <div class="card pass">
    <div class="value">${summary.totalPassed}</div>
    <div class="label">Passed</div>
  </div>
  <div class="card ${overallClass}">
    <div class="value">${summary.totalFailed}</div>
    <div class="label">Failed</div>
  </div>
  <div class="card warn">
    <div class="value">${summary.totalWarnings}</div>
    <div class="label">Warnings</div>
  </div>
</div>

<h2>Issues by Category</h2>
<table>
  <thead><tr>
    <th>Category</th>
    <th>Pass</th><th>Fail</th><th>Warn</th><th>Total</th>
    <th style="min-width:120px">Distribution</th>
  </tr></thead>
  <tbody>${categoryRows}</tbody>
</table>

<h2>URL Results</h2>
${urlSections}

</body>
</html>`;

// ── CSV export (issues only) ──────────────────────────────────────────────────

const csvRows = [
  ['url', 'name', 'http_status', 'response_time_ms', 'category', 'check', 'status', 'message', 'value'].join(',')
];

for (const r of report.results) {
  for (const c of r.checks) {
    if (c.status === 'pass') continue; // issues CSV — skip passes
    const row = [r.url, r.name, r.httpStatus, r.responseTimeMs, c.category, c.check, c.status, c.message, c.value ?? '']
      .map(v => `"${String(v ?? '').replace(/"/g, '""')}"`)
      .join(',');
    csvRows.push(row);
  }
}

// ── write files ───────────────────────────────────────────────────────────────

fs.writeFileSync(HTML_OUT, html, 'utf-8');
fs.writeFileSync(CSV_OUT, csvRows.join('\n'), 'utf-8');

console.log(`HTML report → ${HTML_OUT}`);
console.log(`Issues CSV  → ${CSV_OUT}`);
console.log(`\n  ${summary.totalPassed} passed, ${summary.totalFailed} failed, ${summary.totalWarnings} warnings across ${summary.totalUrls} URL(s)`);
