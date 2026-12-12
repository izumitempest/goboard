import { GITHUB_API_BASE, GITHUB_ACCEPT, GITHUB_PROXY_HEADER, type GitHubAccept } from '../../shared/githubApi.js';

// Relays the app's read-only GitHub requests using the site's GITHUB_TOKEN, so visitors
// share its 5,000 requests an hour instead of GitHub's 60 per IP address (a whole school
// network is one IP). Answers are cached at Vercel's edge, so repeat visits don't reach
// GitHub at all. Only the addresses below are relayed, so the key can't be spent on
// anything else.

const NAME = '[A-Za-z0-9_.-]{1,100}';
const ALLOWED_PATHS = [
  new RegExp(`^/users/${NAME}(/repos|/events/public)?$`),
  new RegExp(`^/repos/${NAME}/${NAME}(/languages|/commits|/contributors|/pulls|/readme|/stargazers)?$`),
];
const ALLOWED_PARAMS = new Set(['per_page', 'page', 'sort', 'direction', 'state', 'type', 'author']);

/** Turns the requested path into a safe GitHub URL, or null if it isn't one the app uses. */
export function githubUrlFor(rawPath: unknown): string | null {
  if (typeof rawPath !== 'string' || rawPath.length > 300) return null;
  let url: URL;
  try {
    url = new URL(rawPath, GITHUB_API_BASE);
  } catch {
    return null;
  }
  if (url.origin !== GITHUB_API_BASE) return null;
  const path = decodeURIComponent(url.pathname);
  if (path.includes('..') || !ALLOWED_PATHS.some((re) => re.test(path))) return null;
  for (const [key, value] of url.searchParams) {
    if (!ALLOWED_PARAMS.has(key) || value.length > 100) return null;
  }
  return url.toString();
}

/** How long Vercel's edge may keep an answer, by GitHub's status. */
export function cacheControlFor(status: number): string {
  if (status === 200) return 'public, max-age=0, s-maxage=120, stale-while-revalidate=600';
  // Not found, empty repo (409), no content (204): stable for a minute
  if (status === 404 || status === 409 || status === 204) return 'public, max-age=0, s-maxage=60';
  // Rate limits and GitHub errors: never cache, so the next request tries again
  return 'no-store';
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const target = githubUrlFor(req.query?.path);
  if (!target) return res.status(400).json({ error: 'Not a GitHub address this site relays' });

  const token = process.env.GITHUB_TOKEN?.trim();
  // Without a key, relaying would share this server's own 60 an hour. Answer without the
  // marker header so the app asks GitHub directly instead.
  if (!token) return res.status(503).json({ error: 'GitHub relay not configured' });

  const acceptKey = String(req.query?.accept || 'json') as GitHubAccept;
  const accept = GITHUB_ACCEPT[acceptKey] || GITHUB_ACCEPT.json;

  try {
    const upstream = await fetch(target, {
      headers: { Accept: accept, Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'goboard' },
    });
    const body = upstream.status === 204 ? '' : await upstream.text();
    if (upstream.status === 403 || upstream.status === 429) {
      console.warn('[github-relay] GitHub refused', upstream.status, 'remaining', upstream.headers.get('x-ratelimit-remaining'));
    }
    res.setHeader(GITHUB_PROXY_HEADER, '1');
    res.setHeader('Cache-Control', cacheControlFor(upstream.status));
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json; charset=utf-8');
    res.status(upstream.status);
    return body ? res.send(body) : res.end();
  } catch (err: any) {
    console.error('[github-relay] request failed:', err?.message || err);
    return res.status(502).json({ error: 'Could not reach GitHub' });
  }
}
