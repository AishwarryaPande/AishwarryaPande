import { chromium } from 'playwright';
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join } from 'path';

interface ViolationWithScreenshot {
  url: string;
  violations: Array<{
    id: string;
    impact: string;
    description: string;
    nodes: number;
    helpUrl?: string;
    html?: string;
  }>;
  screenshotPath: string;
}

async function main() {
  const resultsPath = '/Users/aishwarryapande/accessibility_full_scan_results.json';
  const screenshotDir = '/Users/aishwarryapande/accessibility_screenshots';
  
  mkdirSync(screenshotDir, { recursive: true });

  const results = JSON.parse(readFileSync(resultsPath, 'utf-8'));
  const failedResults = results.filter((r: any) => r.status === 'failed');

  console.log(`Taking screenshots of ${failedResults.length} failed pages...\n`);

  const browser = await chromium.launch({ headless: true });
  const report: ViolationWithScreenshot[] = [];

  for (let i = 0; i < failedResults.length; i++) {
    const item = failedResults[i];
    const url = item.url;
    const violations = item.violations;

    try {
      const page = await browser.newPage();
      
      // Set viewport for consistent screenshots
      await page.setViewportSize({ width: 1280, height: 720 });
      
      console.log(`[${i + 1}/${failedResults.length}] ${url}`);
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
      await page.waitForTimeout(500);

      // Generate filename
      const urlHash = Buffer.from(url).toString('base64').substring(0, 16);
      const screenshotPath = join(screenshotDir, `${i + 1}_${urlHash}.png`);
      
      await page.screenshot({ path: screenshotPath, fullPage: false });
      
      report.push({
        url,
        violations,
        screenshotPath,
      });

      console.log(`  ✓ Screenshot saved`);
      await page.close();
    } catch (err) {
      console.log(`  ✗ Failed to capture: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  await browser.close();

  // Generate HTML report
  generateHtmlReport(report, screenshotDir);
  generateMarkdownReport(report);
}

function generateHtmlReport(report: ViolationWithScreenshot[], screenshotDir: string) {
  const impactColors: Record<string, string> = {
    critical: '#d32f2f',
    serious: '#f57c00',
    moderate: '#fbc02d',
    minor: '#0288d1',
  };

  let html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Accessibility Violations Report</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { 
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, sans-serif;
      background: #f5f5f5;
      padding: 20px;
      line-height: 1.6;
    }
    .container { max-width: 1400px; margin: 0 auto; }
    header { 
      background: white;
      padding: 30px;
      border-radius: 8px;
      margin-bottom: 30px;
      box-shadow: 0 2px 4px rgba(0,0,0,0.1);
    }
    h1 { color: #333; margin-bottom: 10px; }
    .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 20px; margin-top: 20px; }
    .stat { background: #f9f9f9; padding: 15px; border-radius: 4px; border-left: 4px solid #007bff; }
    .stat-value { font-size: 28px; font-weight: bold; color: #007bff; }
    .stat-label { color: #666; font-size: 14px; }
    .violation-card {
      background: white;
      padding: 25px;
      border-radius: 8px;
      margin-bottom: 25px;
      box-shadow: 0 2px 8px rgba(0,0,0,0.1);
      border-left: 5px solid #ddd;
    }
    .card-header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 20px; }
    .card-url { 
      flex: 1;
      font-size: 14px;
      font-family: 'Courier New', monospace;
      background: #f5f5f5;
      padding: 10px;
      border-radius: 4px;
      word-break: break-all;
    }
    .violations-list { margin-bottom: 20px; }
    .violation-item {
      padding: 12px;
      margin-bottom: 8px;
      border-radius: 4px;
      display: flex;
      gap: 12px;
      align-items: flex-start;
    }
    .violation-badge { 
      display: inline-block;
      padding: 4px 8px;
      border-radius: 3px;
      color: white;
      font-size: 12px;
      font-weight: bold;
      white-space: nowrap;
      min-width: 70px;
      text-align: center;
    }
    .critical { background: #d32f2f; }
    .serious { background: #f57c00; }
    .moderate { background: #fbc02d; color: #333; }
    .minor { background: #0288d1; }
    .violation-content { flex: 1; }
    .violation-id { font-weight: bold; color: #333; font-size: 14px; }
    .violation-desc { color: #666; font-size: 13px; margin-top: 4px; }
    .screenshot-container {
      margin-top: 20px;
      background: #f9f9f9;
      padding: 15px;
      border-radius: 4px;
      border: 1px solid #e0e0e0;
    }
    .screenshot-label {
      font-size: 12px;
      color: #666;
      margin-bottom: 10px;
      font-weight: 600;
    }
    .screenshot-wrapper {
      max-height: 600px;
      overflow: auto;
      border-radius: 4px;
      border: 1px solid #ddd;
    }
    .screenshot-wrapper img {
      width: 100%;
      height: auto;
      display: block;
    }
    .footer {
      margin-top: 40px;
      padding: 20px;
      text-align: center;
      color: #999;
      font-size: 12px;
    }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <h1>🔍 Accessibility Violations Report</h1>
      <p>University of Findlay Website - WCAG 2.1 Level AA Compliance</p>
      <p style="color: #999; margin-top: 5px; font-size: 13px;">Generated: ${new Date().toISOString()}</p>
      <div class="stats">
        <div class="stat">
          <div class="stat-value">${report.length}</div>
          <div class="stat-label">Failed Pages</div>
        </div>
        <div class="stat">
          <div class="stat-value">${report.reduce((sum, r) => sum + r.violations.length, 0)}</div>
          <div class="stat-label">Total Violations</div>
        </div>
        <div class="stat">
          <div class="stat-value">${report.filter(r => r.violations.some(v => v.impact === 'critical')).length}</div>
          <div class="stat-label">Critical Issues</div>
        </div>
        <div class="stat">
          <div class="stat-value">${report.filter(r => r.violations.some(v => v.impact === 'serious')).length}</div>
          <div class="stat-label">Serious Issues</div>
        </div>
      </div>
    </header>

    <main>`;

  report.forEach((item, idx) => {
    const maxImpactLevel = {
      critical: 0,
      serious: 1,
      moderate: 2,
      minor: 3,
    };
    const maxImpact = item.violations.reduce((max, v) => {
      const vLevel = maxImpactLevel[v.impact as keyof typeof maxImpactLevel] || 4;
      const currentLevel = maxImpactLevel[max as keyof typeof maxImpactLevel] || 4;
      return vLevel < currentLevel ? v.impact : max;
    }, 'minor');

    const borderColor = impactColors[maxImpact] || '#999';

    html += `
      <div class="violation-card" style="border-left-color: ${borderColor}">
        <div class="card-header">
          <div class="card-url">${item.url}</div>
        </div>
        
        <div class="violations-list">`;

    item.violations.forEach((v) => {
      html += `
          <div class="violation-item" style="background: ${impactColors[v.impact] || '#ddd'}20">
            <span class="violation-badge ${v.impact}">${v.impact.toUpperCase()}</span>
            <div class="violation-content">
              <div class="violation-id">${v.id}</div>
              <div class="violation-desc">${v.description}</div>
              ${v.nodes ? `<div style="margin-top: 4px; font-size: 12px; color: #999;">Affecting ${v.nodes} element(s)</div>` : ''}
            </div>
          </div>`;
    });

    html += `
        </div>

        <div class="screenshot-container">
          <div class="screenshot-label">📸 Page Screenshot</div>
          <div class="screenshot-wrapper">
            <img src="accessibility_screenshots/${item.screenshotPath.split('/').pop()}" alt="Screenshot of ${item.url}">
          </div>
        </div>
      </div>`;
  });

  html += `
    </main>

    <div class="footer">
      <p>Report generated on ${new Date().toLocaleString()}</p>
      <p>WCAG 2.1 Level AA Accessibility Testing</p>
    </div>
  </div>
</body>
</html>`;

  const reportPath = '/Users/aishwarryapande/accessibility_violations_report.html';
  writeFileSync(reportPath, html);
  console.log(`\n✅ HTML Report: ${reportPath}`);
}

function generateMarkdownReport(report: ViolationWithScreenshot[]) {
  let md = `# Accessibility Violations Report with Evidence\n\n`;
  md += `**Generated:** ${new Date().toISOString()}\n\n`;
  md += `**Total Failed Pages:** ${report.length}\n`;
  md += `**Total Violations:** ${report.reduce((sum, r) => sum + r.violations.length, 0)}\n\n`;

  report.forEach((item, idx) => {
    md += `## ${idx + 1}. ${item.url}\n\n`;
    md += `### Violations\n`;
    
    item.violations.forEach((v) => {
      const impactEmoji = {
        critical: '🔴',
        serious: '🟠',
        moderate: '🟡',
        minor: '🔵',
      }[v.impact] || '⚪';
      
      md += `- ${impactEmoji} **${v.id}** (${v.impact})\n`;
      md += `  - ${v.description}\n`;
      if (v.nodes) md += `  - Affecting: ${v.nodes} element(s)\n`;
    });

    md += `\n### Evidence\n`;
    md += `![Screenshot](./accessibility_screenshots/${item.screenshotPath.split('/').pop()})\n\n`;
  });

  const reportPath = '/Users/aishwarryapande/accessibility_violations_with_evidence.md';
  writeFileSync(reportPath, md);
  console.log(`✅ Markdown Report: ${reportPath}`);
}

main().catch(console.error);
