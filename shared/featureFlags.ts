// Features that are built but not open to students yet. Flip a flag to launch.
// Shared by the app and the server-rendered pages (api/render.ts, api/_lib/sitemapHandler.ts),
// so both agree on what's live. Must not import other shared files.

/**
 * Lit Club (short stories, poems, essays). While false, /lit-club and /writing/:id show
 * a "Coming soon" page, writings are left off public profiles and out of the sitemap.
 */
export const LIT_CLUB_LIVE = false;
