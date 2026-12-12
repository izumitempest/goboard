import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { injectPage, type RenderedPage } from './_lib/renderShell.js';
import {
  renderProfilePage,
  renderProjectPage,
  renderWritingPage,
  renderBrowsePage,
  renderLitClubPage,
  renderLitClubComingSoonPage,
  renderFallbackPage,
  type ProjectData,
  type WritingData,
  type AuthorRef,
} from './_lib/pageRenderers.js';
import { ACTIVE_QUESTS } from '../shared/questsConfig.js';
import { BADGES, sortBadges } from '../shared/badges.js';
import { LIT_CLUB_LIVE } from '../shared/featureFlags.js';
import { githubProxyUrl, repoCommitsPath, repoPullsPath, TIMELINE_COMMITS_PER_PAGE } from '../shared/githubApi.js';
import { parseRepo } from './_lib/commitDigest.js';

// Server-rendered HTML for public pages (vercel.json rewrites /u/*, /project/*,
// /writing/*, /browse and /lit-club here). Everyone gets the normal app; the HTML
// just arrives with real titles, share previews, structured data and readable text.
//
// Only public data is read: approved, non-suspended projects and writings, and the
// public user profile fields.

const KINDS = new Set(['profile', 'project', 'writing', 'browse', 'lit-club']);

let shellCache: { at: number; html: string } | null = null;
const SHELL_TTL_MS = 10 * 60 * 1000;

async function loadShell(origin: string): Promise<string> {
  if (shellCache && Date.now() - shellCache.at < SHELL_TTL_MS) return shellCache.html;

  // Bundled with the function via vercel.json "includeFiles".
  const candidates = [
    path.join(process.cwd(), 'dist', 'index.html'),
    path.join(process.cwd(), 'index.html.built'),
  ];
  for (const file of candidates) {
    try {
      const html = await readFile(file, 'utf8');
      if (html.includes('id="root"') && html.includes('/assets/')) {
        shellCache = { at: Date.now(), html };
        return html;
      }
    } catch {
      // try the next one
    }
  }

  // Fallback: the static file is served by the CDN at /index.html.
  const res = await fetch(`${origin}/index.html`, { headers: { 'x-goboard-render': '1' } });
  if (!res.ok) throw new Error(`Could not load app shell (${res.status})`);
  const html = await res.text();
  shellCache = { at: Date.now(), html };
  return html;
}

function originOf(req: any): string {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'goboard-psi.vercel.app').split(',')[0].trim();
  const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
  return `${proto}://${host}`;
}

function iso(value: any): string | null {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (typeof value.seconds === 'number') return new Date(value.seconds * 1000).toISOString();
  return null;
}

function toProject(id: string, d: any): ProjectData {
  return {
    id,
    slug: d.slug,
    title: d.title,
    description: d.description,
    category: d.category,
    techStack: Array.isArray(d.techStack) ? d.techStack : [],
    repoUrl: d.repoUrl,
    demoUrl: d.demoUrl,
    websiteUrl: d.websiteUrl,
    imageUrl: d.imageUrl,
    likes: typeof d.likes === 'number' ? d.likes : undefined,
    datePosted: iso(d.datePosted),
    authorUid: d.authorUid,
    displayName: d.displayName || d.studentName,
    status: d.status,
  };
}

function toWriting(id: string, d: any): WritingData {
  return {
    id,
    title: d.title,
    body: d.body,
    genre: d.genre,
    likes: d.likes,
    datePosted: iso(d.datePosted),
    authorUid: d.authorUid,
    displayName: d.displayName,
  };
}

const isPublic = (d: any) => d && d.approvalStatus === 'approved' && d.isSuspended !== true;

/** Firestore Timestamps (anywhere in the data) as ISO strings, so it can go in JSON. */
export function plainData(value: any): any {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map(plainData);
  if (typeof value === 'object') {
    if (typeof value.toDate === 'function') return value.toDate().toISOString();
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plainData(v)]));
  }
  return value;
}

// Past this the page would get heavy; the app just loads the project as before
const MAX_APP_DATA_CHARS = 250_000;

async function loadAuthor(db: any, uid?: string): Promise<AuthorRef | null> {
  if (!uid) return null;
  const snap = await db.collection('users').doc(uid).get();
  if (!snap.exists) return null;
  const d = snap.data();
  return { uid, handle: d.handle || null, displayName: d.displayName };
}

export async function buildPage(db: any, origin: string, kind: string, id: string): Promise<RenderedPage | null> {
  // Before launch, Lit Club pages render a "Coming soon" page and no writing content.
  if (!LIT_CLUB_LIVE && (kind === 'lit-club' || kind === 'writing')) {
    return renderLitClubComingSoonPage(origin);
  }

  if (kind === 'profile') {
    let uid: string | null = null;
    const handleSnap = await db.collection('handles').doc(id.toLowerCase()).get();
    if (handleSnap.exists) uid = handleSnap.data()?.uid || null;
    const userSnap = await db.collection('users').doc(uid || id).get();
    if (!userSnap.exists) return null;
    uid = userSnap.id;
    const u = userSnap.data();

    const [projSnap, writSnap] = await Promise.all([
      db.collection('projects').where('authorUid', '==', uid).where('approvalStatus', '==', 'approved').limit(50).get(),
      LIT_CLUB_LIVE
        ? db.collection('writings').where('authorUid', '==', uid).where('approvalStatus', '==', 'approved').limit(50).get()
        : Promise.resolve({ docs: [] }),
    ]);
    const projects = projSnap.docs.filter((d: any) => isPublic(d.data())).map((d: any) => toProject(d.id, d.data()));
    const writings = writSnap.docs.filter((d: any) => isPublic(d.data())).map((d: any) => toWriting(d.id, d.data()));
    const completed: string[] = Array.isArray(u.completedQuests) ? u.completedQuests : [];

    return renderProfilePage(
      origin,
      {
        uid,
        handle: u.handle || null,
        displayName: u.displayName,
        photoURL: u.photoURL,
        bio: u.bio,
        department: u.department,
        academicLevel: u.academicLevel,
        xp: u.xp || 0,
        rank: u.rank,
        githubUsername: u.githubProfile?.displayUsername || u.githubProfile?.username || null,
        completedQuestTitles: ACTIVE_QUESTS.filter((q) => completed.includes(q.id)).map((q) => q.title),
        badgeNames: sortBadges(u.badges).map((b) => BADGES[b.id].name),
      },
      projects,
      writings
    );
  }

  if (kind === 'project') {
    let snap = (await db.collection('projects').where('slug', '==', id).limit(1).get()).docs[0];
    if (!snap) {
      const byId = await db.collection('projects').doc(id).get();
      snap = byId.exists ? byId : null;
    }
    if (!snap || !isPublic(snap.data())) return null;
    const project = toProject(snap.id, snap.data());
    const page = renderProjectPage(origin, project, await loadAuthor(db, project.authorUid));

    // The project itself, so the app shows it at once instead of after a Firestore query
    const appData = { kind: 'project', id: snap.id, data: plainData(snap.data()) };
    if (JSON.stringify(appData).length <= MAX_APP_DATA_CHARS) page.appData = appData;

    // The Build Journey's GitHub requests, started through the relay (api/github.ts)
    // while the app is still downloading. Without a key the app asks GitHub directly, so
    // there's nothing to preload.
    const repo = parseRepo(project.repoUrl);
    if (repo && process.env.GITHUB_TOKEN?.trim()) {
      page.preloadFetches = [
        githubProxyUrl(repoCommitsPath(repo.owner, repo.repo, 1, TIMELINE_COMMITS_PER_PAGE)),
        githubProxyUrl(repoPullsPath(repo.owner, repo.repo)),
      ];
    }
    return page;
  }

  if (kind === 'writing') {
    const snap = await db.collection('writings').doc(id).get();
    if (!snap.exists || !isPublic(snap.data())) return null;
    const writing = toWriting(snap.id, snap.data());
    return renderWritingPage(origin, writing, await loadAuthor(db, writing.authorUid));
  }

  if (kind === 'browse') {
    const snap = await db.collection('projects').where('approvalStatus', '==', 'approved').limit(200).get();
    const projects = snap.docs
      .filter((d: any) => isPublic(d.data()))
      .map((d: any) => toProject(d.id, d.data()))
      .sort((a: ProjectData, b: ProjectData) => String(b.datePosted || '').localeCompare(String(a.datePosted || '')))
      .slice(0, 100);
    return renderBrowsePage(origin, projects);
  }

  if (kind === 'lit-club') {
    const snap = await db.collection('writings').where('approvalStatus', '==', 'approved').limit(200).get();
    const writings = snap.docs
      .filter((d: any) => isPublic(d.data()))
      .map((d: any) => toWriting(d.id, d.data()))
      .sort((a: WritingData, b: WritingData) => String(b.datePosted || '').localeCompare(String(a.datePosted || '')))
      .slice(0, 100);
    return renderLitClubPage(origin, writings);
  }

  return null;
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).send('Method not allowed');
  }

  const origin = originOf(req);
  const kind = String(req.query?.kind || '');
  const id = String(req.query?.id || '').slice(0, 200);
  const pagePath = kind === 'browse' || kind === 'lit-club' ? `/${kind}` : `/${kind === 'profile' ? 'u' : kind}/${encodeURIComponent(id)}`;

  let shell: string;
  try {
    shell = await loadShell(origin);
  } catch (err: any) {
    console.error('[render] shell unavailable:', err?.message || err);
    // Last resort: let the browser fetch the static app shell itself (it has any
    // preview-protection cookies we lack) and swap it in. The URL stays the same.
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res
      .status(200)
      .send(
        '<!DOCTYPE html><html><head><meta charset="utf-8"><title>GoBoard</title></head><body>' +
          "<script>fetch('/index.html').then(function(r){return r.text()}).then(function(h){document.open();document.write(h);document.close();});</script>" +
          '</body></html>'
      );
  }

  let page: RenderedPage | null = null;
  try {
    if (!LIT_CLUB_LIVE && (kind === 'lit-club' || kind === 'writing')) {
      page = renderLitClubComingSoonPage(origin);
    } else if (KINDS.has(kind)) {
      const adminMod = await import('./_lib/admin.js');
      if (adminMod.hasServiceAccountCredentials()) {
        page = await buildPage(adminMod.getAdminDb(), origin, kind, id);
      }
    }
  } catch (err: any) {
    console.error('[render] data load failed:', kind, id, err?.message || err);
  }

  // Missing / private / not-yet-approved: serve the plain app (it handles auth and 404s)
  // and keep it out of search results. Always 200 so authors can open their own drafts.
  const finalPage = page || renderFallbackPage(origin, pagePath);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader(
    'Cache-Control',
    page ? 'public, max-age=0, s-maxage=300, stale-while-revalidate=86400' : 'public, max-age=0, s-maxage=60'
  );
  return res.status(200).send(injectPage(shell, finalPage));
}
