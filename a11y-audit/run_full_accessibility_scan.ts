import { chromium, Page } from 'playwright';
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

interface AccessibilityViolation {
  id: string;
  impact: string;
  description: string;
  nodes: number;
  helpUrl?: string;
  target?: string[];
  html?: string;
}

interface ScanResult {
  url: string;
  status: 'passed' | 'failed' | 'error';
  violations: AccessibilityViolation[];
  error?: string;
}

function extractUrlsFromSource(filePath: string): string[] {
  const content = readFileSync(filePath, 'utf-8');
  const matches = content.match(/https:\/\/findlayedu\.wpenginepowered\.com[^'"\s,)]*/g) || [];

  const cleaned = matches
    .map((u) => u.trim())
    .map((u) => u.endsWith('/') ? u : u)
    .filter((u) => u.startsWith('https://findlayedu.wpenginepowered.com'));

  return [...new Set(cleaned)];
}

async function injectAndRunAxe(page: Page, axeCode: string): Promise<AccessibilityViolation[]> {
  await page.evaluate((code) => {
    // eslint-disable-next-line no-eval
    eval(code);
  }, axeCode);

  await page.waitForTimeout(300);

  const violations = await page.evaluate(async () => {
    // @ts-ignore
    if (!window.axe) return [];

    // @ts-ignore
    const results = await window.axe.run();

    return results.violations.map((v: any) => ({
      id: v.id,
      impact: v.impact || 'unknown',
      description: v.description,
      nodes: v.nodes.length,
      helpUrl: v.helpUrl,
      target: v.nodes?.[0]?.target,
      html: v.nodes?.[0]?.html,
    }));
  });

  return violations;
}

async function main() {
  const sourceFile = '/Users/aishwarryapande/accessibility_test.ts';
  const urls = extractUrlsFromSource(sourceFile);

  if (!urls.length) {
    throw new Error(`No URLs found in ${sourceFile}`);
  }

  const axePath = join('/Users/aishwarryapande/node_modules/axe-core/axe.min.js');
  const axeCode = readFileSync(axePath, 'utf-8');

  console.log(`Found ${urls.length} unique URLs.`);
  console.log('Starting full accessibility scan...\n');

  const browser = await chromium.launch({ headless: true });
  const results: ScanResult[] = [];

  for (let i = 0; i < urls.length; i++) {
    const url = urls[i];
    const page = await browser.newPage();

    try {
      process.stdout.write(`[${i + 1}/${urls.length}] ${url}\n`);
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
      await page.waitForTimeout(500);

      const violations = await injectAndRunAxe(page, axeCode);

      results.push({
        url,
        status: violations.length ? 'failed' : 'passed',
        violations,
      });

      if (violations.length) {
        process.stdout.write(`  ❌ ${violations.length} violation(s)\n`);
      } else {
        process.stdout.write(`  ✅ passed\n`);
      }
    } catch (err: any) {
      results.push({
        url,
        status: 'error',
        violations: [],
        error: err?.message || String(err),
      });
      process.stdout.write(`  ⚠️ error: ${err?.message || String(err)}\n`);
    } finally {
      await page.close();
    }
  }

  await browser.close();

  const failed = results.filter((r) => r.status === 'failed');
  const passed = results.filter((r) => r.status === 'passed').length;
  const errors = results.filter((r) => r.status === 'error').length;
  const totalViolations = failed.reduce((sum, r) => sum + r.violations.length, 0);

  const byRule = new Map<string, { impact: string; count: number; urls: string[] }>();
  for (const r of failed) {
    for (const v of r.violations) {
      const prev = byRule.get(v.id) || { impact: v.impact, count: 0, urls: [] };
      prev.count += 1;
      prev.urls.push(r.url);
      byRule.set(v.id, prev);
    }
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    totalUrls: urls.length,
    passed,
    failed: failed.length,
    errors,
    totalViolations,
    rules: [...byRule.entries()].map(([id, data]) => ({ id, ...data })),
  };

  writeFileSync('/Users/aishwarryapande/accessibility_full_scan_results.json', JSON.stringify(results, null, 2));
  writeFileSync('/Users/aishwarryapande/accessibility_full_scan_summary.json', JSON.stringify(summary, null, 2));

  const lines: string[] = [];
  lines.push('# Full Accessibility Scan Summary');
  lines.push('');
  lines.push(`Generated: ${summary.generatedAt}`);
  lines.push(`Total URLs: ${summary.totalUrls}`);
  lines.push(`Passed: ${summary.passed}`);
  lines.push(`Failed: ${summary.failed}`);
  lines.push(`Errors: ${summary.errors}`);
  lines.push(`Total Violations: ${summary.totalViolations}`);
  lines.push('');
  lines.push('## Violations by Rule');
  lines.push('');

  const sortedRules = summary.rules.sort((a, b) => b.count - a.count);
  for (const r of sortedRules) {
    lines.push(`- ${r.id} (${r.impact}): ${r.count}`);
  }

  lines.push('');
  lines.push('## Failed URLs');
  lines.push('');
  for (const r of failed) {
    const ruleList = r.violations.map((v) => `${v.id}(${v.impact})`).join(', ');
    lines.push(`- ${r.url} -> ${ruleList}`);
  }

  writeFileSync('/Users/aishwarryapande/accessibility_full_scan_summary.md', lines.join('\n'));

  console.log('\nScan complete.');
  console.log('Saved:');
  console.log('- /Users/aishwarryapande/accessibility_full_scan_results.json');
  console.log('- /Users/aishwarryapande/accessibility_full_scan_summary.json');
  console.log('- /Users/aishwarryapande/accessibility_full_scan_summary.md');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
