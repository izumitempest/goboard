// Fills the built index.html with page-specific metadata and readable content, so
// link previews (WhatsApp, X, Slack), search engines and AI crawlers that don't run
// JavaScript see real content. React replaces the #root content when it starts.

export interface RenderedPage {
  title: string;
  description: string;
  canonical: string;
  image?: string | null;
  ogType?: 'website' | 'profile' | 'article';
  jsonLd?: Record<string, unknown> | null;
  bodyHtml: string;
  noindex?: boolean;
  /**
   * The page's data for the app, so it can show the page without waiting for Firestore.
   * Read by services/embeddedData.ts. Public data only: the HTML is cached at the edge.
   */
  appData?: unknown;
  /** Cross-origin GET requests the app makes on load, started early with rel=preload. */
  preloadFetches?: string[];
}

/** id of the <script type="application/json"> holding RenderedPage.appData. */
export const APP_DATA_ID = 'goboard-data';

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** JSON for a <script type="application/ld+json"> block that can't break out of the tag. */
export function safeJsonLd(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/** Plain-text excerpt: collapses whitespace and cuts at a word boundary. */
export function excerpt(text: unknown, max = 200): string {
  const clean = String(text ?? '')
    .replace(/[#*_`>\[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trim()}…`;
}

export function injectPage(indexHtml: string, page: RenderedPage): string {
  const title = escapeHtml(page.title);
  const description = escapeHtml(excerpt(page.description, 300));
  const canonical = escapeHtml(page.canonical);
  const image = page.image ? escapeHtml(page.image) : null;

  const head = [
    `<link rel="canonical" href="${canonical}" />`,
    page.noindex ? '<meta name="robots" content="noindex" />' : '',
    '<meta property="og:site_name" content="GoBoard" />',
    `<meta property="og:type" content="${page.ogType || 'website'}" />`,
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta property="og:url" content="${canonical}" />`,
    image ? `<meta property="og:image" content="${image}" />` : '',
    `<meta name="twitter:card" content="${image ? 'summary_large_image' : 'summary'}" />`,
    `<meta name="twitter:title" content="${title}" />`,
    `<meta name="twitter:description" content="${description}" />`,
    image ? `<meta name="twitter:image" content="${image}" />` : '',
    page.jsonLd ? `<script type="application/ld+json">${safeJsonLd(page.jsonLd)}</script>` : '',
    // Opens the connection and starts the requests while the app's scripts download.
    // crossorigin="anonymous" matches the app's own fetch(), so it reuses the response.
    ...(page.preloadFetches?.length
      ? [
          ...page.preloadFetches.map((url) => `<link rel="preload" as="fetch" crossorigin="anonymous" href="${escapeHtml(url)}" />`),
        ]
      : []),
    page.appData !== undefined ? `<script type="application/json" id="${APP_DATA_ID}">${safeJsonLd(page.appData)}</script>` : '',
  ]
    .filter(Boolean)
    .join('\n    ');

  let html = indexHtml.replace(/<title>[\s\S]*?<\/title>/, `<title>${title}</title>`);
  html = html.replace(
    /<meta name="description" content="[^"]*"\s*\/?>/,
    `<meta name="description" content="${description}" />`
  );

  if (/<!--seo:start-->[\s\S]*?<!--seo:end-->/.test(html)) {
    html = html.replace(/<!--seo:start-->[\s\S]*?<!--seo:end-->/, `<!--seo:start-->\n    ${head}\n    <!--seo:end-->`);
  } else {
    html = html.replace('</head>', `    ${head}\n  </head>`);
  }

  // Replacement function so "$" in content is never treated as a pattern.
  html = html.replace(/<div id="root"><\/div>/, () => `<div id="root">${page.bodyHtml}</div>`);
  return html;
}
