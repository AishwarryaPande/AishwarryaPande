const fs = require('fs');

const reportPath = 'test-results/seo-SEO-QA-sitemap-driven-SEO-audit/seo-report.json';
const data = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
const issues = data.issues || [];
const byCat = {};

for (const issue of issues) {
  const key = `${issue.category} :: ${issue.message}`;
  if (!byCat[key]) {
    byCat[key] = { count: 0, urls: [] };
  }
  byCat[key].count += 1;
  if (byCat[key].urls.length < 10) {
    byCat[key].urls.push(issue.url);
  }
}

const sorted = Object.entries(byCat).sort((a, b) => b[1].count - a[1].count);

let md = '# SEO QA Summary\n\n';
md += `Base URL: ${data.baseUrl}\n\n`;
md += `URLs audited: ${data.urlCount}\n\n`;
md += `Total issues: ${data.issueCount}\n\n`;
md += '## Issue breakdown\n';

for (const [key, value] of sorted) {
  md += `\n### ${key}\n- Count: ${value.count}\n- Sample URLs:\n`;
  for (const url of value.urls) {
    md += `  - ${url}\n`;
  }
}

md += '\n## Notes\n- sitemap.xml not accessible (timeout/504).\n- Author sitemap provided: /author-sitemap.xml.\n';

fs.writeFileSync('test-results/seo-summary.md', md);
console.log('Wrote test-results/seo-summary.md');
