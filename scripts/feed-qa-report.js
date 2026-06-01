import fs from 'node:fs';
import path from 'node:path';

const LIVE_BASE_URL = (process.env.LIVE_BASE_URL ?? 'https://www.gamespot.com').replace(/\/$/, '');
const STAGING_BASE_URL = (process.env.STAGING_BASE_URL ?? 'https://gamespot-staging.go-vip.net').replace(/\/$/, '');
const REQUEST_TIMEOUT_MS = 20000;
const FEED_COMPARE_ITEMS = Number(process.env.FEED_COMPARE_ITEMS ?? 10);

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

const feeds = [...publicFeeds, ...additionalFeeds];

const safeFetch = async (url) => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        Accept: 'application/rss+xml, application/xml;q=0.9, */*;q=0.8'
      }
    });
    const text = await response.text();
    return {
      status: response.status,
      contentType: response.headers.get('content-type') ?? '',
      body: text
    };
  } catch (error) {
    return { status: 0, contentType: '', body: '' };
  } finally {
    clearTimeout(timeout);
  }
};

const stripCdata = (value) => value.replace(/^<!\[CDATA\[|\]\]>$/g, '').trim();

const extractTag = (block, tag) => {
  const match = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return match ? stripCdata(match[1].trim()) : '';
};

const parseItems = (xml) => {
  const matches = [...xml.matchAll(/<item[\s\S]*?>([\s\S]*?)<\/item>/gi)];
  return matches.map((match) => {
    const block = match[1];
    return {
      title: extractTag(block, 'title'),
      link: extractTag(block, 'link'),
      guid: extractTag(block, 'guid'),
      pubDate: extractTag(block, 'pubDate')
    };
  });
};

const normalizeKey = (value) => (value ?? '').trim().toLowerCase();

const latestPubDate = (items) => {
  const timestamps = items
    .map((item) => Date.parse(item.pubDate))
    .filter((value) => !Number.isNaN(value));
  if (timestamps.length === 0) return 0;
  return Math.max(...timestamps);
};

const compareFeeds = (liveItems, stagingItems) => {
  const take = Math.min(FEED_COMPARE_ITEMS, liveItems.length, stagingItems.length);
  const liveKeys = new Set(liveItems.slice(0, take).map((item) => normalizeKey(item.guid || item.link || item.title)));
  const stagingKeys = new Set(stagingItems.slice(0, take).map((item) => normalizeKey(item.guid || item.link || item.title)));
  const missingInStaging = [...liveKeys].filter((key) => !stagingKeys.has(key));
  const missingInLive = [...stagingKeys].filter((key) => !liveKeys.has(key));
  return {
    missingInStaging: missingInStaging.slice(0, FEED_COMPARE_ITEMS),
    missingInLive: missingInLive.slice(0, FEED_COMPARE_ITEMS)
  };
};

const toCsv = (rows) => {
  const header = Object.keys(rows[0] ?? {}).join(',');
  const lines = rows.map((row) =>
    Object.values(row)
      .map((value) => {
        const cell = value ?? '';
        const escaped = String(cell).replace(/"/g, '""');
        return `"${escaped}"`;
      })
      .join(',')
  );
  return [header, ...lines].join('\n');
};

const buildRow = (feedPath, live, staging, comparison) => {
  const liveItems = parseItems(live.body);
  const stagingItems = parseItems(staging.body);
  const liveCount = liveItems.length;
  const stagingCount = stagingItems.length;
  const diffCount = liveCount - stagingCount;
  const diffPercent = liveCount === 0 ? 0 : Math.abs(diffCount) / liveCount;
  const liveLatest = latestPubDate(liveItems);
  const stagingLatest = latestPubDate(stagingItems);

  return {
    feedPath,
    liveUrl: `${LIVE_BASE_URL}${feedPath}`,
    stagingUrl: `${STAGING_BASE_URL}${feedPath}`,
    liveStatus: live.status,
    stagingStatus: staging.status,
    liveContentType: live.contentType,
    stagingContentType: staging.contentType,
    liveItemCount: liveCount,
    stagingItemCount: stagingCount,
    diffCount,
    diffPercent: diffPercent.toFixed(2),
    liveLatestPubDate: liveLatest ? new Date(liveLatest).toISOString() : '',
    stagingLatestPubDate: stagingLatest ? new Date(stagingLatest).toISOString() : '',
    missingInStagingTopItems: comparison.missingInStaging.join(' | '),
    missingInLiveTopItems: comparison.missingInLive.join(' | ')
  };
};

const main = async () => {
  const rows = [];
  for (const feedPath of feeds) {
    const liveUrl = `${LIVE_BASE_URL}${feedPath}`;
    const stagingUrl = `${STAGING_BASE_URL}${feedPath}`;
    const [live, staging] = await Promise.all([safeFetch(liveUrl), safeFetch(stagingUrl)]);
    const comparison = compareFeeds(parseItems(live.body), parseItems(staging.body));
    rows.push(buildRow(feedPath, live, staging, comparison));
  }

  const csv = toCsv(rows);
  const outputPath = path.join(process.cwd(), 'test-results', 'feed-qa-report.csv');
  fs.writeFileSync(outputPath, csv);
  console.log(`Feed QA report written to ${outputPath}`);
};

main();
