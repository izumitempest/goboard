import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import site from '../../api/site';
import names from '../../api/names';

// Vercel Hobby allows 12 serverless functions (each .ts directly in api/). Several
// public addresses share a function through vercel.json rewrites; these tests keep
// those addresses pointing at something real.

const vercel = JSON.parse(readFileSync('vercel.json', 'utf8'));
const rewrites: { source: string; destination: string }[] = vercel.rewrites;

function mockRes() {
  const res: any = { statusCode: 0, body: undefined, headers: {} as Record<string, string> };
  res.status = (c: number) => ((res.statusCode = c), res);
  res.json = (b: unknown) => ((res.body = b), res);
  res.send = (b: unknown) => ((res.body = b), res);
  res.end = () => res;
  res.setHeader = (k: string, v: string) => ((res.headers[k.toLowerCase()] = v), res);
  return res;
}

describe('serverless functions', () => {
  it('stay within the Hobby plan limit of 12', () => {
    const functions = readdirSync('api').filter((f) => f.endsWith('.ts'));
    expect(functions.length).toBeLessThanOrEqual(12);
  });

  it('every rewrite to /api/... lands on a function that exists', () => {
    for (const { destination } of rewrites) {
      const match = destination.match(/^\/api\/([\w-]+)/);
      if (match) expect(existsSync(`api/${match[1]}.ts`), destination).toBe(true);
    }
  });

  it('keeps the old public addresses', () => {
    const to = (source: string) => rewrites.find((r) => r.source === source)?.destination;
    expect(to('/api/docs')).toBe('/api/site?route=docs');
    expect(to('/sitemap.xml')).toBe('/api/site?route=sitemap');
    expect(to('/api/sitemap')).toBe('/api/site?route=sitemap');
    expect(to('/api/claim-handle')).toBe('/api/names?route=claim-handle');
    expect(to('/api/project-availability')).toBe('/api/names?route=project-availability');
  });

  it('answers 404 for an unknown or missing route', async () => {
    for (const fn of [site, names]) {
      for (const route of [undefined, 'nope']) {
        const res = mockRes();
        await fn({ method: 'GET', headers: {}, query: { route } }, res);
        expect(res.statusCode).toBe(404);
      }
    }
  });

  it('passes each route to its handler', async () => {
    // Without admin credentials these handlers answer without touching Firestore
    const res = mockRes();
    await names({ method: 'GET', headers: {}, query: { route: 'claim-handle' } }, res);
    expect(res.statusCode).toBe(405); // claim-handle only takes POST

    const res2 = mockRes();
    await names({ method: 'POST', headers: {}, body: {}, query: { route: 'project-availability' } }, res2);
    expect(res2.statusCode).toBe(400); // title is required

    const res3 = mockRes();
    await site({ method: 'POST', headers: {}, query: { route: 'docs' } }, res3);
    expect(res3.statusCode).toBe(405); // docs only takes GET
  });

  it('serves the sitemap and the docs', async () => {
    const saved = { ...process.env };
    delete process.env.FIREBASE_SERVICE_ACCOUNT;
    delete process.env.FIREBASE_PRIVATE_KEY;
    try {
      const map = mockRes();
      await site({ method: 'GET', headers: { host: 'goboard.test' }, query: { route: 'sitemap' } }, map);
      expect(map.statusCode).toBe(200);
      expect(String(map.body)).toContain('<urlset');
      expect(String(map.body)).toContain('https://goboard.test/browse');

      const docs = mockRes();
      await site({ method: 'GET', headers: { accept: 'application/json' }, query: { route: 'docs' } }, docs);
      expect(docs.statusCode).toBe(200);
      expect(JSON.stringify(docs.body)).toContain('/api/docs');
    } finally {
      process.env = saved;
    }
  });
});
