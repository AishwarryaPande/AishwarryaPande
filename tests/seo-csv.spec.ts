import { test } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const REQUEST_TIMEOUT_MS = 15_000;
const INPUT_CSV = path.join(process.cwd(), 'input', 'urls.csv');
const REPORT_JSON = path.join(process.cwd(), 'test-results', 'seo-csv-report.json');

// ── types ─────────────────────────────────────────────────────────────────────

type CheckStatus = 'pass' | 'fail' | 'warn';

type CheckResult = {
  check: string;
  category: string;
  status: CheckStatus;
  message: string;
  value?: string;
};

type UrlResult = {
  url: string;
  name: string;
  httpStatus: number;
  responseTimeMs: number;
  error?: string;
  checks: CheckResult[];
  passCount: number;
  failCount: number;
  warnCount: number;
};

type Report = {
  generatedAt: string;
  csvSource: string;
  summary: {
    totalUrls: number;
    totalChecks: number;
    totalPassed: number;
    totalFailed: number;
    totalWarnings: number;
    byCategory: Record<string, { pass: number; fail: number; warn: number }>;
  };
  results: UrlResult[];
};

// ── CSV parsing ───────────────────────────────────────────────────────────────

function splitCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (const char of line) {
    if (char === '"') { inQuotes = !inQuotes; }
    else if (char === ',' && !inQuotes) { result.push(current); current = ''; }
    else { current += char; }
  }
  result.push(current);
  return result;
}

function parseCsv(content: string): Array<Record<string, string>> {
  const lines = content
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l.length > 0 && !l.startsWith('#'));
  if (lines.length < 2) return [];
  const [headerLine, ...dataLines] = lines;
  const headers = headerLine.split(',').map(h => h.trim().toLowerCase());
  return dataLines.map(line => {
    const values = splitCsvLine(line);
    return Object.fromEntries(headers.map((h, i) => [h, values[i]?.trim() ?? '']));
  });
}

// ── HTML helpers ──────────────────────────────────────────────────────────────

const findFirst = (pattern: RegExp, html: string) =>
  html.match(pattern)?.[1]?.trim() ?? '';

const findAll = (pattern: RegExp, html: string) =>
  [...html.matchAll(pattern)].map(m => m[1]).filter(Boolean) as string[];

const getMetaContent = (html: string, attr: 'name' | 'property', value: string) => {
  const tagMatch = html.match(new RegExp(`<meta[^>]*${attr}=["']${value}["'][^>]*>`, 'i'));
  if (!tagMatch) return '';
  return findFirst(/content=["']([^"']*)["']/i, tagMatch[0]);
};

const getCanonical = (html: string) => {
  const tags = findAll(/(<link[^>]*rel=["']canonical["'][^>]*>)/gi, html);
  if (tags.length === 0) return { href: '', count: 0 };
  return { href: findFirst(/href=["']([^"']*)["']/i, tags[0]), count: tags.length };
};

const getTitle = (html: string) =>
  findFirst(/<title[^>]*>([\s\S]*?)<\/title>/i, html);

const countTag = (tag: string, html: string) =>
  [...html.matchAll(new RegExp(`<${tag}\\b`, 'gi'))].length;

const hasJsonLd = (html: string) =>
  /<script[^>]*type=["']application\/ld\+json["'][^>]*>/i.test(html);

const getHtmlLang = (html: string) =>
  findFirst(/<html[^>]*lang=["']([^"']*)["']/i, html);

const hasViewport = (html: string) =>
  /<meta[^>]*name=["']viewport["'][^>]*>/i.test(html);

const hasCharset = (html: string) =>
  /<meta[^>]*charset=/i.test(html);

const countHreflang = (html: string) =>
  [...html.matchAll(/<link[^>]*hreflang=/gi)].length;

const countImagesWithoutAlt = (html: string) =>
  [...html.matchAll(/<img[^>]*>/gi)]
    .map(m => m[0])
    .filter(tag => !/alt=["'][^"']*["']/i.test(tag)).length;

const normalizeUrl = (url: string) => url.replace(/\/$/, '');
const inRange = (s: string, min: number, max: number) =>
  s.length >= min && s.length <= max;

// ── internal link cache & helpers ─────────────────────────────────────────────

const linkStatusCache = new Map<string, { status: number; finalUrl: string }>();

function extractInternalLinks(html: string, pageUrl: string): string[] {
  const pageHost = new URL(pageUrl).hostname;
  const seen = new Set<string>();
  const result: string[] = [];
  for (const m of [...html.matchAll(/<a[^>]+href=["']([^"']+)["'][^>]*/gi)]) {
    const href = m[1]?.trim();
    if (!href || href.startsWith('#') || href.startsWith('mailto:') ||
        href.startsWith('tel:') || href.startsWith('javascript:') || href.startsWith('data:')) continue;
    try {
      let abs: string;
      if (href.startsWith('http://') || href.startsWith('https://')) {
        const u = new URL(href);
        if (u.hostname !== pageHost) continue;
        abs = u.origin + u.pathname + (u.search ?? '');
      } else if (href.startsWith('/')) {
        const base = new URL(pageUrl);
        const u = new URL(href, base.origin);
        abs = u.origin + u.pathname + (u.search ?? '');
      } else {
        continue;
      }
      if (!seen.has(abs)) { seen.add(abs); result.push(abs); }
    } catch { /* malformed URL */ }
  }
  return result;
}

// ── check builder ─────────────────────────────────────────────────────────────

function addCheck(
  checks: CheckResult[],
  check: string,
  category: string,
  condition: boolean,
  passMsg: string,
  failMsg: string,
  value?: string,
  failStatus: CheckStatus = 'fail'
): void {
  checks.push({
    check,
    category,
    status: condition ? 'pass' : failStatus,
    message: condition ? passMsg : failMsg,
    value,
  });
}

// ── safe fetch ────────────────────────────────────────────────────────────────

const safeGet = async (request: APIRequestContext, url: string) => {
  try {
    return await request.get(url, { timeout: REQUEST_TIMEOUT_MS });
  } catch {
    return { ok: () => false, status: () => 0, headers: () => ({}), text: async () => '', url: () => '' } as unknown as ReturnType<APIRequestContext['get']>;
  }
};

async function checkLinkStatus(
  request: APIRequestContext,
  linkUrl: string
): Promise<{ status: number; finalUrl: string }> {
  const cached = linkStatusCache.get(linkUrl);
  if (cached) return cached;
  const resp = await safeGet(request, linkUrl);
  const result = { status: resp.status(), finalUrl: resp.url() };
  linkStatusCache.set(linkUrl, result);
  return result;
}

// ── per-URL audit ─────────────────────────────────────────────────────────────

async function auditUrl(
  request: APIRequestContext,
  url: string,
  name: string
): Promise<UrlResult> {
  const checks: CheckResult[] = [];

  addCheck(checks, 'https', 'security',
    url.startsWith('https://'),
    'URL uses HTTPS', 'URL does not use HTTPS');

  const start = Date.now();
  const response = await safeGet(request, url);
  const responseTimeMs = Date.now() - start;
  const httpStatus = response.status();

  if (httpStatus === 0) {
    checks.push({ check: 'reachability', category: 'http', status: 'fail', message: 'Request failed (timeout or network error)' });
    const failCount = checks.filter(c => c.status === 'fail').length;
    return { url, name, httpStatus, responseTimeMs, error: 'Request failed', checks, passCount: checks.length - failCount, failCount, warnCount: 0 };
  }

  addCheck(checks, 'http-status', 'http',
    httpStatus === 200,
    'HTTP 200 OK', `Non-200 status code (${httpStatus})`, String(httpStatus));

  // Pre-populate the link cache so other pages linking here get a free hit
  if (httpStatus > 0) {
    const mainFinalUrl = response.url() || url;
    linkStatusCache.set(url, { status: httpStatus, finalUrl: mainFinalUrl });
    const noSlash = url.replace(/\/$/, '');
    if (noSlash !== url) linkStatusCache.set(noSlash, { status: httpStatus, finalUrl: mainFinalUrl });
  }

  // Detect if the URL itself redirected (sitemap URLs should be canonical)
  const finalResponseUrl = response.url();
  const normFinal = (u: string) => u.toLowerCase().replace(/\/$/, '');
  const urlRedirected = !!finalResponseUrl && normFinal(finalResponseUrl) !== normFinal(url);
  checks.push({
    check: 'url-redirect',
    category: 'redirects',
    status: urlRedirected ? 'warn' : 'pass',
    message: urlRedirected ? `URL redirects to: ${finalResponseUrl}` : 'URL is canonical (no redirect)',
    value: urlRedirected ? finalResponseUrl : undefined,
  });

  if (httpStatus !== 200) {
    return tally(url, name, httpStatus, responseTimeMs, checks);
  }

  const contentType = response.headers()['content-type'] ?? '';
  addCheck(checks, 'content-type', 'http',
    contentType.includes('text/html'),
    'Content-Type is text/html', `Non-HTML Content-Type: ${contentType}`, contentType);

  if (!contentType.includes('text/html')) {
    return tally(url, name, httpStatus, responseTimeMs, checks);
  }

  checks.push({
    check: 'response-time',
    category: 'performance',
    status: responseTimeMs <= 3000 ? 'pass' : 'warn',
    message: responseTimeMs <= 3000
      ? `Response time OK (${responseTimeMs}ms)`
      : `Slow response time (${responseTimeMs}ms — target ≤3000ms)`,
    value: String(responseTimeMs),
  });

  const html = await response.text();

  // Title
  const title = getTitle(html);
  addCheck(checks, 'title-presence', 'title', !!title,
    'Title tag present', 'Missing <title> tag', title || undefined);
  if (title) {
    addCheck(checks, 'title-length', 'title',
      inRange(title, 10, 70),
      `Title length OK (${title.length} chars)`,
      `Title length outside 10–70 chars (${title.length} chars)`,
      String(title.length));
  }

  // Meta description
  const desc = getMetaContent(html, 'name', 'description');
  addCheck(checks, 'meta-desc-presence', 'description', !!desc,
    'Meta description present', 'Missing meta description');
  if (desc) {
    addCheck(checks, 'meta-desc-length', 'description',
      inRange(desc, 50, 160),
      `Description length OK (${desc.length} chars)`,
      `Description length outside 50–160 chars (${desc.length} chars)`,
      String(desc.length));
  }

  // Canonical
  const { href: canonHref, count: canonCount } = getCanonical(html);
  addCheck(checks, 'canonical-presence', 'canonical', canonCount > 0,
    'Canonical tag present', 'Missing canonical tag');
  if (canonCount > 0) {
    addCheck(checks, 'canonical-unique', 'canonical', canonCount === 1,
      'Single canonical tag', `Multiple canonical tags found (${canonCount})`, String(canonCount));
    if (canonCount === 1) {
      addCheck(checks, 'canonical-href', 'canonical', !!canonHref,
        'Canonical href is not empty', 'Canonical href is empty');
      if (canonHref) {
        addCheck(checks, 'canonical-absolute', 'canonical',
          canonHref.startsWith('http'),
          'Canonical is an absolute URL', 'Canonical is not an absolute URL', canonHref);
        addCheck(checks, 'canonical-self', 'canonical',
          normalizeUrl(canonHref) === normalizeUrl(url),
          'Canonical matches page URL', 'Canonical does not match page URL', canonHref);
      }
    }
  }

  // Robots
  const robotsMeta = getMetaContent(html, 'name', 'robots');
  if (robotsMeta) {
    addCheck(checks, 'robots-meta-noindex', 'robots',
      !robotsMeta.toLowerCase().includes('noindex'),
      'Meta robots OK (no noindex)', 'Meta robots contains noindex', robotsMeta);
  } else {
    checks.push({ check: 'robots-meta', category: 'robots', status: 'pass', message: 'No meta robots tag (default is index,follow)' });
  }

  const xRobots = response.headers()['x-robots-tag'] ?? '';
  if (xRobots) {
    addCheck(checks, 'x-robots-noindex', 'robots',
      !xRobots.toLowerCase().includes('noindex'),
      'X-Robots-Tag OK (no noindex)', 'X-Robots-Tag contains noindex', xRobots);
  } else {
    checks.push({ check: 'x-robots-tag', category: 'robots', status: 'pass', message: 'No X-Robots-Tag header' });
  }

  // Headings
  const h1Count = countTag('h1', html);
  const h2Count = countTag('h2', html);
  addCheck(checks, 'h1-count', 'headings', h1Count === 1,
    `Exactly one H1 (found ${h1Count})`, `H1 count must be 1 (found ${h1Count})`, String(h1Count));
  addCheck(checks, 'h2-presence', 'headings', h2Count > 0,
    `H2 tags present (${h2Count})`, 'No H2 tags found on page', String(h2Count), 'warn');

  // Open Graph
  const ogTitle = getMetaContent(html, 'property', 'og:title');
  const ogDesc = getMetaContent(html, 'property', 'og:description');
  const ogUrl = getMetaContent(html, 'property', 'og:url');
  const ogType = getMetaContent(html, 'property', 'og:type');
  const ogImage = getMetaContent(html, 'property', 'og:image');
  addCheck(checks, 'og-title', 'open-graph', !!ogTitle, 'og:title present', 'Missing og:title');
  addCheck(checks, 'og-description', 'open-graph', !!ogDesc, 'og:description present', 'Missing og:description');
  addCheck(checks, 'og-url', 'open-graph', !!ogUrl, 'og:url present', 'Missing og:url');
  addCheck(checks, 'og-type', 'open-graph', !!ogType, 'og:type present', 'Missing og:type');
  addCheck(checks, 'og-image', 'open-graph', !!ogImage, 'og:image present', 'Missing og:image', undefined, 'warn');

  // Structured data
  addCheck(checks, 'json-ld', 'structured-data', hasJsonLd(html),
    'JSON-LD structured data present', 'No JSON-LD structured data found', undefined, 'warn');

  // Technical
  addCheck(checks, 'viewport', 'technical', hasViewport(html),
    'Viewport meta tag present', 'Missing viewport meta tag');
  addCheck(checks, 'charset', 'technical', hasCharset(html),
    'Charset meta tag present', 'Missing charset meta tag');
  const htmlLang = getHtmlLang(html);
  addCheck(checks, 'html-lang', 'technical', !!htmlLang,
    `HTML lang attribute present (${htmlLang})`, 'Missing lang attribute on <html>');

  // Accessibility
  const missingAlt = countImagesWithoutAlt(html);
  addCheck(checks, 'img-alt', 'accessibility', missingAlt === 0,
    'All images have alt attributes',
    `${missingAlt} image(s) missing alt attribute`, String(missingAlt), 'warn');

  // Hreflang (informational — only logged if present)
  const hreflangCount = countHreflang(html);
  if (hreflangCount > 0) {
    checks.push({ check: 'hreflang', category: 'international', status: 'pass',
      message: `Hreflang tags present (${hreflangCount})`, value: String(hreflangCount) });
  }

  // Internal links — broken & redirecting link audit
  const internalLinks = extractInternalLinks(html, url);
  // Check sequentially to avoid triggering rate-limiting under high concurrency
  const uncachedLinks = internalLinks.filter(l => !linkStatusCache.has(l)).slice(0, 5);
  for (const linkUrl of uncachedLinks) {
    await checkLinkStatus(request, linkUrl);
  }
  const normLink = (u: string) => u.toLowerCase().replace(/\/$/, '');
  const redirectingLinks: string[] = [];
  const brokenLinks: string[] = [];
  for (const link of internalLinks) {
    const r = linkStatusCache.get(link);
    if (!r) continue;
    if (r.status === 404 || r.status === 410 || r.status >= 500 || r.status === 0) {
      brokenLinks.push(link);
    } else if (r.finalUrl && normLink(r.finalUrl) !== normLink(link)) {
      redirectingLinks.push(link);
    }
  }
  const checkedLinkCount = internalLinks.filter(l => linkStatusCache.has(l)).length;
  if (internalLinks.length > 0) {
    addCheck(checks, 'internal-links-broken', 'links',
      brokenLinks.length === 0,
      `No broken internal links (${checkedLinkCount}/${internalLinks.length} links checked)`,
      `${brokenLinks.length} broken internal link(s) found`,
      brokenLinks.slice(0, 5).join('\n') || undefined);
    addCheck(checks, 'internal-links-redirect', 'links',
      redirectingLinks.length === 0,
      `No redirecting internal links (${checkedLinkCount}/${internalLinks.length} links checked)`,
      `${redirectingLinks.length} internal link(s) redirect to different URLs`,
      redirectingLinks.slice(0, 5).join('\n') || undefined,
      'warn');
  } else {
    checks.push({ check: 'internal-links', category: 'links', status: 'pass',
      message: 'No internal links found on page' });
  }

  return tally(url, name, httpStatus, responseTimeMs, checks);
}

function tally(
  url: string, name: string, httpStatus: number, responseTimeMs: number, checks: CheckResult[]
): UrlResult {
  return {
    url, name, httpStatus, responseTimeMs, checks,
    passCount: checks.filter(c => c.status === 'pass').length,
    failCount: checks.filter(c => c.status === 'fail').length,
    warnCount: checks.filter(c => c.status === 'warn').length,
  };
}

// ── test ──────────────────────────────────────────────────────────────────────

test.describe('SEO CSV Audit', () => {
  test('CSV-driven SEO audit', async ({ request }, testInfo) => {
    test.setTimeout(60 * 60 * 1000);

    if (!fs.existsSync(INPUT_CSV)) {
      throw new Error(
        `Input CSV not found: ${INPUT_CSV}\n` +
        `Create input/urls.csv with at least a "url" column.`
      );
    }

    const rows = parseCsv(fs.readFileSync(INPUT_CSV, 'utf-8'));
    const validRows = rows.filter(r => r.url?.startsWith('http'));

    if (validRows.length === 0) {
      throw new Error('No valid URLs found in input/urls.csv');
    }

    const concurrency = Number(process.env.SEO_CONCURRENCY ?? 8);
    console.log(`\nAuditing ${validRows.length} URL(s) from ${INPUT_CSV} (concurrency=${concurrency})\n`);

    const results: UrlResult[] = new Array(validRows.length);
    let completed = 0;

    for (let i = 0; i < validRows.length; i += concurrency) {
      const batch = validRows.slice(i, i + concurrency);
      const batchResults = await Promise.all(
        batch.map(row => auditUrl(request, row.url, row.name || row.url))
      );
      for (let j = 0; j < batchResults.length; j++) {
        const result = batchResults[j];
        results[i + j] = result;
        completed++;
        const icon = result.failCount > 0 ? '✗' : result.warnCount > 0 ? '⚠' : '✓';
        console.log(`  [${completed}/${validRows.length}] ${icon} [${result.passCount}✓ ${result.failCount}✗ ${result.warnCount}⚠]  ${result.url}`);
      }
    }

    // Build summary
    const byCategory: Record<string, { pass: number; fail: number; warn: number }> = {};
    for (const r of results) {
      for (const c of r.checks) {
        if (!byCategory[c.category]) byCategory[c.category] = { pass: 0, fail: 0, warn: 0 };
        byCategory[c.category][c.status]++;
      }
    }

    const report: Report = {
      generatedAt: new Date().toISOString(),
      csvSource: INPUT_CSV,
      summary: {
        totalUrls: results.length,
        totalChecks: results.reduce((s, r) => s + r.checks.length, 0),
        totalPassed: results.reduce((s, r) => s + r.passCount, 0),
        totalFailed: results.reduce((s, r) => s + r.failCount, 0),
        totalWarnings: results.reduce((s, r) => s + r.warnCount, 0),
        byCategory,
      },
      results,
    };

    const reportBody = JSON.stringify(report, null, 2);

    fs.mkdirSync(path.dirname(REPORT_JSON), { recursive: true });
    fs.writeFileSync(REPORT_JSON, reportBody);

    const attachPath = testInfo.outputPath('seo-csv-report.json');
    fs.writeFileSync(attachPath, reportBody);
    await testInfo.attach('seo-csv-report.json', { contentType: 'application/json', body: reportBody });

    console.log(`\n── Summary ──────────────────────────────────────────`);
    console.log(`  URLs:     ${report.summary.totalUrls}`);
    console.log(`  Checks:   ${report.summary.totalChecks}`);
    console.log(`  Passed:   ${report.summary.totalPassed}`);
    console.log(`  Failed:   ${report.summary.totalFailed}`);
    console.log(`  Warnings: ${report.summary.totalWarnings}`);
    console.log(`\n  JSON  → ${REPORT_JSON}`);
    console.log(`  Run "npm run report:seo-csv" to generate HTML + CSV reports.\n`);
  });
});
