import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const dataPath = path.join(process.cwd(), 'data', 'redirects.csv');

type RedirectCase = {
  from: string;
  status: number;
  to?: string;
};

function parseRedirectsCsv(filePath: string): RedirectCase[] {
  const raw = fs.readFileSync(filePath, 'utf-8');
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));

  if (lines.length === 0) {
    return [];
  }

  const [header, ...rows] = lines;
  const hasHeader = header.toLowerCase().startsWith('from,');
  const dataRows = hasHeader ? rows : lines;

  return dataRows.map((row) => {
    const [from, status, to] = row.split(',');
    return {
      from: from?.trim(),
      status: Number(status?.trim()),
      to: to?.trim() || undefined
    };
  });
}

const redirects = parseRedirectsCsv(dataPath);

test.describe('GS redirects', () => {
  test('redirect data is present', async () => {
    expect(redirects.length).toBeGreaterThan(0);
  });

  for (const redirect of redirects) {
    test(`Redirect ${redirect.status} ${redirect.from}`, async ({ request }, testInfo) => {
      const response = await request.get(redirect.from, {
        maxRedirects: 0
      });

      expect(response.status(), 'Expected status code').toBe(redirect.status);

      const location = response.headers()['location'];
      if (redirect.to) {
        expect(location, 'Expected redirect location').toBe(redirect.to);
      } else {
        testInfo.annotations.push({
          type: 'info',
          description: `No expected redirect target provided. Location: ${location ?? 'none'}`
        });
      }
    });
  }
});
