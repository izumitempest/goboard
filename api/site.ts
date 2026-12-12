import docs from './_lib/docsHandler.js';
import sitemap from './_lib/sitemapHandler.js';

// Public, read-only site files, in one function to stay within Vercel Hobby's 12.
// vercel.json rewrites each public address here with ?route=:
//   /api/docs                  -> route=docs     (machine-readable docs, JSON or Markdown)
//   /sitemap.xml, /api/sitemap -> route=sitemap

export const config = { runtime: 'nodejs' };

const ROUTES: Record<string, (req: any, res: any) => unknown> = { docs, sitemap };

export default async function handler(req: any, res: any) {
  const route = ROUTES[String(req.query?.route || '')];
  if (!route) return res.status(404).json({ error: 'Not found' });
  return route(req, res);
}
