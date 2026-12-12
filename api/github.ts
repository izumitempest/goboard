import relay from './_lib/githubProxy.js';

// GET /api/github?path=/repos/owner/name/commits%3Fpage%3D1 relays a read-only GitHub
// request with the site's key, cached at the edge. See api/_lib/githubProxy.ts.

export const config = { runtime: 'nodejs' };

export default relay;
