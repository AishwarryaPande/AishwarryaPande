import { test, expect, APIRequestContext } from '@playwright/test';
import fs from 'node:fs';

const BASE_URL = 'https://gamespot-development.go-vip.net/';
const DEFAULT_MAX_URLS = 100;
const REQUEST_TIMEOUT_MS = 15000;

type SeoIssue = {
  url: string;
  category: string;
  message: string;
  value?: string;
};

const textBetween = (value: string, min: number, max: number) => value.length >= min && value.length <= max;

const normalizeUrl = (url: string) => url.replace(/\/$/, '');

const findFirstMatch = (pattern: RegExp, html: string) => {
  const match = html.match(pattern);
  return match?.[1]?.trim() ?? '';
};

const findAllMatches = (pattern: RegExp, html: string) => {
  const matches = [...html.matchAll(pattern)];
  return matches.map((match) => match[1]).filter(Boolean);
};

const getMetaContent = (html: string, attr: 'name' | 'property', value: string) => {
  const regex = new RegExp(`<meta[^>]*${attr}=["']${value}["'][^>]*>`, 'i');
  const tag = findFirstMatch(regex, html);
  if (!tag) {
    return '';
  }
  return findFirstMatch(/content=["']([^"']*)["']/i, tag);
};

const getCanonical = (html: string) => {
  const tags = findAllMatches(/(<link[^>]*rel=["']canonical["'][^>]*>)/gi, html);
  if (tags.length === 0) {
    return { href: '', count: 0 };
  }
  const href = findFirstMatch(/href=["']([^"']*)["']/i, tags[0]);
  return { href, count: tags.length };
};

const getTitle = (html: string) => findFirstMatch(/<title[^>]*>([\s\S]*?)<\/title>/i, html);

const countH1 = (html: string) => [...html.matchAll(/<h1\b/gi)].length;

const extractUrlsFromSitemap = (xml: string) =>
  [...xml.matchAll(/<loc>([^<]+)<\/loc>/gi)].map((match) => match[1].trim());

const fetchSitemapUrls = async (request: APIRequestContext, sitemapUrl: string): Promise<string[]> => {
  const response = await safeGet(request, sitemapUrl);
  if (!response.ok()) {
    return [];
  }
  const xml = await response.text();
  const sitemapUrls = extractUrlsFromSitemap(xml);
  const isIndex = xml.includes('<sitemapindex');
  if (!isIndex) {
    return sitemapUrls;
  }

  const nestedUrls: string[] = [];
  for (const child of sitemapUrls) {
    const childUrls = await fetchSitemapUrls(request, child);
    nestedUrls.push(...childUrls);
  }
  return nestedUrls;
};

const addIssue = (issues: SeoIssue[], url: string, category: string, message: string, value?: string) => {
  issues.push({ url, category, message, value });
};

const safeGet = async (request: APIRequestContext, url: string, timeout = REQUEST_TIMEOUT_MS) => {
  try {
    return await request.get(url, { timeout });
  } catch (error) {
    return { ok: () => false, status: () => 0, headers: () => ({}), text: async () => '' } as any;
  }
};

test.describe('SEO QA', () => {
  test('sitemap-driven SEO audit', async ({ request }, testInfo) => {
    test.setTimeout(15 * 60 * 1000);

    const issues: SeoIssue[] = [];

    const robotsTxt = await safeGet(request, new URL('/robots.txt', BASE_URL).toString());
    if (robotsTxt.status() !== 200) {
      addIssue(issues, BASE_URL, 'robots', 'robots.txt is not accessible', String(robotsTxt.status()));
    }

    const sitemapCandidates = [
      new URL('/sitemap.xml', BASE_URL).toString(),
      new URL('/sitemap_index.xml', BASE_URL).toString(),
      new URL('/sitemap-index.xml', BASE_URL).toString(),
      new URL('/sitemapindex.xml', BASE_URL).toString(),
      new URL('/author-sitemap.xml', BASE_URL).toString()
    ];

    let sitemapRoot = sitemapCandidates[0];
    let sitemapOk = false;
    for (const candidate of sitemapCandidates) {
      const sitemapResponse = await safeGet(request, candidate);
      if (sitemapResponse.status() === 200) {
        sitemapRoot = candidate;
        sitemapOk = true;
        break;
      }
      if (candidate.endsWith('/sitemap.xml')) {
        addIssue(issues, BASE_URL, 'sitemap', 'sitemap.xml is not accessible', String(sitemapResponse.status()));
      }
    }

    let urls = sitemapOk ? await fetchSitemapUrls(request, sitemapRoot) : [];
    urls = urls.filter((url) => url.startsWith(BASE_URL));

    const maxUrls = Number(process.env.SEO_MAX_URLS ?? DEFAULT_MAX_URLS);
    if (maxUrls > 0 && urls.length > maxUrls) {
      addIssue(
        issues,
        BASE_URL,
        'sitemap',
        `Sitemap URL count truncated to ${maxUrls}. Set SEO_MAX_URLS=0 to scan all URLs.`,
        String(urls.length)
      );
      urls = urls.slice(0, maxUrls);
    }

    if (urls.length === 0) {
      addIssue(issues, BASE_URL, 'sitemap', 'No URLs discovered in sitemap');
    }

    if (!urls.includes(BASE_URL)) {
      urls.unshift(BASE_URL);
    }

    for (const url of urls) {
      const response = await safeGet(request, url);
      const status = response.status();
      if (status !== 200) {
        addIssue(issues, url, 'http', 'Non-200 status code', String(status));
        continue;
      }

      const contentType = response.headers()['content-type'] ?? '';
      if (!contentType.includes('text/html')) {
        addIssue(issues, url, 'content', 'Non-HTML content type', contentType);
        continue;
      }

      const html = await response.text();
      const title = getTitle(html);
      if (!title) {
        addIssue(issues, url, 'title', 'Missing <title>');
      } else if (!textBetween(title, 10, 70)) {
        addIssue(issues, url, 'title', 'Title length outside 10-70 characters', String(title.length));
      }

      const description = getMetaContent(html, 'name', 'description');
      if (!description) {
        addIssue(issues, url, 'description', 'Missing meta description');
      } else if (!textBetween(description, 50, 160)) {
        addIssue(issues, url, 'description', 'Description length outside 50-160 characters', String(description.length));
      }

      const { href: canonicalHref, count: canonicalCount } = getCanonical(html);
      if (canonicalCount === 0) {
        addIssue(issues, url, 'canonical', 'Missing canonical tag');
      } else if (canonicalCount > 1) {
        addIssue(issues, url, 'canonical', 'Multiple canonical tags detected', String(canonicalCount));
      } else if (!canonicalHref) {
        addIssue(issues, url, 'canonical', 'Canonical href is empty');
      } else if (!canonicalHref.startsWith('http')) {
        addIssue(issues, url, 'canonical', 'Canonical is not absolute', canonicalHref);
      } else if (normalizeUrl(canonicalHref) !== normalizeUrl(url)) {
        addIssue(issues, url, 'canonical', 'Canonical does not match URL', canonicalHref);
      }

      const robotsMeta = getMetaContent(html, 'name', 'robots');
      if (robotsMeta && robotsMeta.toLowerCase().includes('noindex')) {
        addIssue(issues, url, 'robots', 'Meta robots contains noindex', robotsMeta);
      }

      const xRobots = response.headers()['x-robots-tag'] ?? '';
      if (xRobots.toLowerCase().includes('noindex')) {
        addIssue(issues, url, 'robots', 'X-Robots-Tag contains noindex', xRobots);
      }

      const h1Count = countH1(html);
      if (h1Count !== 1) {
        addIssue(issues, url, 'h1', 'Page should have exactly one H1', String(h1Count));
      }

      const ogTitle = getMetaContent(html, 'property', 'og:title');
      const ogDescription = getMetaContent(html, 'property', 'og:description');
      const ogUrl = getMetaContent(html, 'property', 'og:url');
      const ogType = getMetaContent(html, 'property', 'og:type');

      if (!ogTitle) addIssue(issues, url, 'open-graph', 'Missing og:title');
      if (!ogDescription) addIssue(issues, url, 'open-graph', 'Missing og:description');
      if (!ogUrl) addIssue(issues, url, 'open-graph', 'Missing og:url');
      if (!ogType) addIssue(issues, url, 'open-graph', 'Missing og:type');

      const twitterCard = getMetaContent(html, 'name', 'twitter:card');
      if (!twitterCard) {
        addIssue(issues, url, 'twitter', 'Missing twitter:card');
      }
    }

    const report = {
      baseUrl: BASE_URL,
      urlCount: urls.length,
      issueCount: issues.length,
      issues
    };

    const reportBody = JSON.stringify(report, null, 2);
    const reportPath = testInfo.outputPath('seo-report.json');
    fs.writeFileSync(reportPath, reportBody);

    await testInfo.attach('seo-report.json', {
      contentType: 'application/json',
      body: reportBody
    });

    expect(issues, 'SEO issues found. See attached seo-report.json.').toHaveLength(0);
  });
});
