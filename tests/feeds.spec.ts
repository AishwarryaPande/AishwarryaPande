import { test, expect, APIRequestContext } from '@playwright/test';

type FeedItem = {
  title: string;
  link: string;
  guid: string;
  pubDate: string;
  description: string;
};

type FeedResult = {
  url: string;
  status: number;
  contentType: string;
  items: FeedItem[];
};

const LIVE_BASE_URL = (process.env.LIVE_BASE_URL ?? 'https://www.gamespot.com').replace(/\/$/, '');
const STAGING_BASE_URL = (process.env.STAGING_BASE_URL ?? 'https://gamespot-staging.go-vip.net').replace(/\/$/, '');
const REQUEST_TIMEOUT_MS = 20000;
const FEED_COMPARE_ITEMS = Number(process.env.FEED_COMPARE_ITEMS ?? 10);
const FEED_MAX_DIFF_PERCENT = Number(process.env.FEED_MAX_DIFF_PERCENT ?? 0.3);
const FEED_MIN_OVERLAP = Number(process.env.FEED_MIN_OVERLAP ?? 0);
const YAHOO_DELAY_MINUTES = Number(process.env.YAHOO_DELAY_MINUTES ?? 60);
const YAHOO_FEED_PATH = '/feeds/yah-hooooooo-oo';
const YAHOO_SOURCE_FEED_PATH = '/feeds/news';

const publicFeeds = [
  '/feeds/mashup',
  '/feeds/news',
  '/feeds/game-news',
  '/feeds/entertainment-news',
  '/feeds/anime-news',
  '/feeds/reviews',
  '/feeds/video',
  '/feeds/image-galleries'
];

const additionalFeeds = [
  '/feeds/yah-hooooooo-oo',
  '/feeds/deals',
  '/gamefly/feed',
  '/gamefly/feed?dharma=articles',
  '/gamefly/feed?dharma=reviews',
  '/gamefly/feed?dharma=videos',
  '/gamefly/feed?dharma=articles&page=1&itemsPerPage=10&datePublished=2024-02-10%2005:30:15&lastModified=2026-02-10%2004:30:01',
  '/gamefly/feed?dharma=reviews&page=1&itemsPerPage=10&datePublished=2024-02-10%2005:30:15&lastModified=2026-02-10%2004:30:01',
  '/gamefly/feed?dharma=videos&page=1&itemsPerPage=10&datePublished=2024-02-10%2005:30:15&lastModified=2026-02-10%2004:30:01'
];

const allFeeds = [...publicFeeds, ...additionalFeeds];

const safeGet = async (request: APIRequestContext, url: string, timeout = REQUEST_TIMEOUT_MS) => {
  try {
    return await request.get(url, {
      timeout,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        Accept: 'application/rss+xml, application/xml;q=0.9, */*;q=0.8'
      }
    });
  } catch (error) {
    return { ok: () => false, status: () => 0, headers: () => ({}), text: async () => '' } as any;
  }
};

const stripCdata = (value: string) => value.replace(/^<!\[CDATA\[|\]\]>$/g, '').trim();

const extractTag = (block: string, tag: string) => {
  const match = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return match ? stripCdata(match[1].trim()) : '';
};

const normalizeKey = (value: string) => value.trim().toLowerCase();

const parseFeedItems = (xml: string): FeedItem[] => {
  const items: FeedItem[] = [];
  const matches = [...xml.matchAll(/<item[\s\S]*?>([\s\S]*?)<\/item>/gi)];

  for (const match of matches) {
    const block = match[1];
    items.push({
      title: extractTag(block, 'title'),
      link: extractTag(block, 'link'),
      guid: extractTag(block, 'guid'),
      pubDate: extractTag(block, 'pubDate'),
      description: extractTag(block, 'description')
    });
  }

  return items;
};

const fetchFeed = async (request: APIRequestContext, baseUrl: string, path: string): Promise<FeedResult> => {
  const url = `${baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
  const response = await safeGet(request, url);
  const status = response.status();
  const contentType = response.headers()['content-type'] ?? '';
  const body = await response.text();
  const items = parseFeedItems(body);
  return { url, status, contentType, items };
};

const validateFeedItems = (items: FeedItem[]) => {
  const missing = items.filter((item) => !item.title || !item.link || !item.pubDate);
  return {
    missingCount: missing.length,
    missingSample: missing.slice(0, 3)
  };
};

const compareFeeds = (live: FeedResult, staging: FeedResult) => {
  const liveCount = live.items.length;
  const stagingCount = staging.items.length;
  const diffRatio = liveCount === 0 ? 0 : Math.abs(liveCount - stagingCount) / liveCount;

  const take = Math.min(FEED_COMPARE_ITEMS, liveCount, stagingCount);
  const liveKeys = new Set(live.items.slice(0, take).map((item) => normalizeKey(item.guid || item.link || item.title)));
  const stagingKeys = new Set(staging.items.slice(0, take).map((item) => normalizeKey(item.guid || item.link || item.title)));

  let overlap = 0;
  for (const key of liveKeys) {
    if (stagingKeys.has(key)) overlap += 1;
  }

  const overlapRatio = take === 0 ? 0 : overlap / take;
  const missingInStaging = [...liveKeys].filter((key) => !stagingKeys.has(key));
  const missingInLive = [...stagingKeys].filter((key) => !liveKeys.has(key));
  return { diffRatio, overlapRatio, liveCount, stagingCount, missingInStaging, missingInLive };
};

const getLatestPubDate = (items: FeedItem[]) => {
  const timestamps = items
    .map((item) => Date.parse(item.pubDate))
    .filter((value) => !Number.isNaN(value));
  if (timestamps.length === 0) return 0;
  return Math.max(...timestamps);
};

const minutesBetween = (newer: number, older: number) => Math.floor((newer - older) / (60 * 1000));

test.describe('Feed endpoints', () => {
  for (const feedPath of allFeeds) {
    test(`RSS feed ${feedPath}`, async ({ request }, testInfo) => {
      const live = await fetchFeed(request, LIVE_BASE_URL, feedPath);
      const staging = await fetchFeed(request, STAGING_BASE_URL, feedPath);

      testInfo.attach(`live-${feedPath}.json`, {
        contentType: 'application/json',
        body: JSON.stringify(live, null, 2)
      });

      testInfo.attach(`staging-${feedPath}.json`, {
        contentType: 'application/json',
        body: JSON.stringify(staging, null, 2)
      });

      expect(live.status, 'Live feed should return 200').toBe(200);
      expect(staging.status, 'Staging feed should return 200').toBe(200);

      expect(live.contentType.toLowerCase(), 'Live feed content-type should be XML').toContain('xml');
      expect(staging.contentType.toLowerCase(), 'Staging feed content-type should be XML').toContain('xml');

      expect(live.items.length, 'Live feed should include items').toBeGreaterThan(0);
      expect(staging.items.length, 'Staging feed should include items').toBeGreaterThan(0);

      const liveValidation = validateFeedItems(live.items);
      const stagingValidation = validateFeedItems(staging.items);

      expect(
        liveValidation.missingCount,
        `Live feed has items missing required fields: ${JSON.stringify(liveValidation.missingSample)}`
      ).toBe(0);

      expect(
        stagingValidation.missingCount,
        `Staging feed has items missing required fields: ${JSON.stringify(stagingValidation.missingSample)}`
      ).toBe(0);

      const comparison = compareFeeds(live, staging);
      testInfo.attach(`compare-${feedPath}.json`, {
        contentType: 'application/json',
        body: JSON.stringify(
          {
            liveCount: comparison.liveCount,
            stagingCount: comparison.stagingCount,
            diffRatio: comparison.diffRatio,
            overlapRatio: comparison.overlapRatio,
            missingInStaging: comparison.missingInStaging.slice(0, FEED_COMPARE_ITEMS),
            missingInLive: comparison.missingInLive.slice(0, FEED_COMPARE_ITEMS)
          },
          null,
          2
        )
      });
      expect(
        comparison.diffRatio,
        `Item count difference too high (live=${comparison.liveCount}, staging=${comparison.stagingCount})`
      ).toBeLessThanOrEqual(FEED_MAX_DIFF_PERCENT);

      expect(
        comparison.overlapRatio,
        `Top items overlap too low between live and staging (overlap=${comparison.overlapRatio})`
      ).toBeGreaterThanOrEqual(FEED_MIN_OVERLAP);
    });
  }

  test('Yahoo RSS delay is at least 60 minutes', async ({ request }, testInfo) => {
    const liveYahoo = await fetchFeed(request, LIVE_BASE_URL, YAHOO_FEED_PATH);
    const liveSource = await fetchFeed(request, LIVE_BASE_URL, YAHOO_SOURCE_FEED_PATH);
    const stagingYahoo = await fetchFeed(request, STAGING_BASE_URL, YAHOO_FEED_PATH);
    const stagingSource = await fetchFeed(request, STAGING_BASE_URL, YAHOO_SOURCE_FEED_PATH);

    const liveYahooLatest = getLatestPubDate(liveYahoo.items);
    const liveSourceLatest = getLatestPubDate(liveSource.items);
    const stagingYahooLatest = getLatestPubDate(stagingYahoo.items);
    const stagingSourceLatest = getLatestPubDate(stagingSource.items);

    const liveDelay = minutesBetween(liveSourceLatest, liveYahooLatest);
    const stagingDelay = minutesBetween(stagingSourceLatest, stagingYahooLatest);

    testInfo.attach('yahoo-delay.json', {
      contentType: 'application/json',
      body: JSON.stringify(
        {
          live: {
            yahooUrl: liveYahoo.url,
            sourceUrl: liveSource.url,
            yahooLatest: liveYahooLatest,
            sourceLatest: liveSourceLatest,
            delayMinutes: liveDelay
          },
          staging: {
            yahooUrl: stagingYahoo.url,
            sourceUrl: stagingSource.url,
            yahooLatest: stagingYahooLatest,
            sourceLatest: stagingSourceLatest,
            delayMinutes: stagingDelay
          }
        },
        null,
        2
      )
    });

    expect(liveYahoo.status, 'Live Yahoo feed should return 200').toBe(200);
    expect(stagingYahoo.status, 'Staging Yahoo feed should return 200').toBe(200);
    expect(liveSource.status, 'Live source feed should return 200').toBe(200);
    expect(stagingSource.status, 'Staging source feed should return 200').toBe(200);

    expect(liveYahooLatest, 'Live Yahoo feed should include pubDate values').toBeGreaterThan(0);
    expect(stagingYahooLatest, 'Staging Yahoo feed should include pubDate values').toBeGreaterThan(0);
    expect(liveSourceLatest, 'Live source feed should include pubDate values').toBeGreaterThan(0);
    expect(stagingSourceLatest, 'Staging source feed should include pubDate values').toBeGreaterThan(0);

    expect(
      liveDelay,
      `Live Yahoo feed delay should be at least ${YAHOO_DELAY_MINUTES} minutes (actual ${liveDelay} minutes)`
    ).toBeGreaterThanOrEqual(YAHOO_DELAY_MINUTES);

    expect(
      stagingDelay,
      `Staging Yahoo feed delay should be at least ${YAHOO_DELAY_MINUTES} minutes (actual ${stagingDelay} minutes)`
    ).toBeGreaterThanOrEqual(YAHOO_DELAY_MINUTES);
  });
});