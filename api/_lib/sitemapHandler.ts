import { buildSitemapXml, type SitemapEntry } from './sitemap.js';
import { LIT_CLUB_LIVE } from '../../shared/featureFlags.js';

// /sitemap.xml, served by api/site.ts (vercel.json rewrites it there): public pages, approved projects and
// writings, and every claimed profile handle. Cached for an hour at the edge.

function iso(value: any): string | null {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  return null;
}

export default async function handler(req: any, res: any) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'goboard-psi.vercel.app').split(',')[0].trim();
  const origin = `https://${host}`;

  const entries: SitemapEntry[] = [
    { loc: `${origin}/`, changefreq: 'weekly', priority: 1 },
    { loc: `${origin}/browse`, changefreq: 'daily', priority: 0.9 },
    // Lit Club is listed once it launches.
    ...(LIT_CLUB_LIVE ? [{ loc: `${origin}/lit-club`, changefreq: 'daily' as const, priority: 0.7 }] : []),
    { loc: `${origin}/docs`, changefreq: 'monthly', priority: 0.6 },
    { loc: `${origin}/stats`, changefreq: 'weekly', priority: 0.4 },
  ];

  try {
    const adminMod = await import('./admin.js');
    if (adminMod.hasServiceAccountCredentials()) {
      const db = adminMod.getAdminDb();
      const [projects, writings, handles] = await Promise.all([
        db.collection('projects').where('approvalStatus', '==', 'approved').select('slug', 'isSuspended', 'datePosted').get(),
        LIT_CLUB_LIVE
          ? db.collection('writings').where('approvalStatus', '==', 'approved').select('isSuspended', 'datePosted').get()
          : Promise.resolve({ docs: [] as any[] }),
        db.collection('handles').select().get(),
      ]);
      for (const d of projects.docs) {
        const p = d.data();
        if (p.isSuspended) continue;
        entries.push({ loc: `${origin}/project/${encodeURIComponent(p.slug || d.id)}`, lastmod: iso(p.datePosted), changefreq: 'weekly', priority: 0.8 });
      }
      for (const d of writings.docs) {
        const w = d.data();
        if (w.isSuspended) continue;
        entries.push({ loc: `${origin}/writing/${encodeURIComponent(d.id)}`, lastmod: iso(w.datePosted), changefreq: 'monthly', priority: 0.6 });
      }
      for (const d of handles.docs) {
        entries.push({ loc: `${origin}/u/${encodeURIComponent(d.id)}`, changefreq: 'weekly', priority: 0.7 });
      }
    }
  } catch (err: any) {
    console.error('[sitemap] failed to list content:', err?.message || err);
  }

  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400');
  return res.status(200).send(buildSitemapXml(entries));
}
