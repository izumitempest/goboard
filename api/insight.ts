import { generateStructuredJson, resolveAiProvider, AiNotConfiguredError } from './_lib/aiProvider.js';
import { createRateLimiter } from './_lib/rateLimit.js';
import { insightContentHash, readSavedInsight, saveInsight, type SavedInsight } from './_lib/insightCache.js';
import { buildProjectSummaryPrompt, parseProjectSummaryResponse } from '../shared/projectSummary.js';
import { buildProjectInsightPrompt, parseInsightResponse, INSIGHT_SCHEMA } from '../shared/projectInsight.js';

// Both actions here call a paid model, so each signed-in user gets a fixed number
// of model calls an hour. A saved insight is returned before the limiter is
// consulted, so reading a cached insight never costs one of those calls.
// (Per-instance best-effort — see api/_lib/rateLimit.ts.)
const MODEL_CALLS_PER_HOUR = 30;
const describeLimiter = createRateLimiter(MODEL_CALLS_PER_HOUR, 60 * 60 * 1000);
const insightLimiter = createRateLimiter(MODEL_CALLS_PER_HOUR, 60 * 60 * 1000);

const REPO_FULL_NAME_RE = /^[A-Za-z0-9_.-]{1,120}\/[A-Za-z0-9_.-]{1,120}$/;
const PROJECT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

const TRY_AGAIN_LATER = 'The AI service is busy right now. Please try again in a moment.';

/** Verifies the Firebase ID token, or answers the request with the right error and returns null. */
async function requireSignIn(req: any, res: any, message: string): Promise<string | null> {
  const { verifyAuth, AuthError } = await import('./_lib/admin.js');
  try {
    const auth = await verifyAuth(req);
    return auth.uid;
  } catch (err: any) {
    const status = err instanceof AuthError ? err.status : err?.status || 401;
    res.status(status).json({ error: message });
    return null;
  }
}

// ─────────────────────────────────────────────────────────────
// "Draft with AI" in the submit form: { action: 'describe', repoFullName, title?, techStack? }
// The README and repo metadata are read here on the server, so the only text the
// client contributes is two short hints about the form it is filling.
// ─────────────────────────────────────────────────────────────
async function handleDescribe(req: any, res: any, body: any) {
  const uid = await requireSignIn(req, res, 'Sign in to draft a description with AI.');
  if (!uid) return;

  if (!describeLimiter.check(uid)) {
    return res.status(429).json({ error: 'Too many AI drafts this hour. Please try again later.' });
  }

  const repoFullName = typeof body?.repoFullName === 'string' ? body.repoFullName.trim() : '';
  if (!REPO_FULL_NAME_RE.test(repoFullName)) {
    return res.status(400).json({ error: 'repoFullName must look like "owner/repo".' });
  }
  const [owner, repo] = repoFullName.split('/');

  const provider = resolveAiProvider();
  if (!provider) {
    return res.status(503).json({ error: 'AI drafting is not configured on this deployment.' });
  }

  const { fetchServerRepoContext } = await import('./_lib/githubServer.js');
  const context = await fetchServerRepoContext(owner, repo);

  const title = typeof body?.title === 'string' ? body.title : '';
  const techStack = typeof body?.techStack === 'string' ? body.techStack : '';

  if (!context.readme && !context.description && !title.trim() && !techStack.trim()) {
    return res.status(422).json({
      error: 'Could not read that repository. Check the repo is public and has a README, or describe it yourself.',
    });
  }

  const prompt = buildProjectSummaryPrompt({
    repoFullName,
    title,
    repoDescription: context.description,
    readmeExcerpt: context.readme ?? undefined,
    language: context.language,
    topics: context.topics,
    techStack,
  });

  try {
    const text = await generateStructuredJson({
      prompt,
      jsonSchema: {
        name: 'project_summary',
        properties: {
          description: { type: 'string' },
          summary: { type: 'string' },
        },
        required: ['description', 'summary'],
      },
      maxOutputTokens: 1024,
    });

    const parsed = parseProjectSummaryResponse(text);
    if (!parsed) {
      console.error('Describe: model returned an unusable payload');
      return res.status(503).json({ error: TRY_AGAIN_LATER });
    }

    return res.status(200).json({
      ...parsed,
      usedReadme: Boolean(context.readme),
    });
  } catch (error: any) {
    if (error instanceof AiNotConfiguredError) {
      return res.status(503).json({ error: error.message });
    }
    console.error('Describe: AI call failed:', error);
    return res.status(503).json({ error: TRY_AGAIN_LATER });
  }
}

// ─────────────────────────────────────────────────────────────
// "Generate" on a project page: { projectId }
//
// The client sends only the id. The project is read here, so the prompt can't be
// steered by request text, and the insight is written once per version of the
// project and saved: the model is called again only when the project's content
// changes. A saved insight is public — like the project — so signed-out visitors
// get it too, without a model call.
// ─────────────────────────────────────────────────────────────
async function handleInsight(req: any, res: any, body: any) {
  const projectId = typeof body?.projectId === 'string' ? body.projectId.trim() : '';
  if (!PROJECT_ID_RE.test(projectId)) {
    return res.status(400).json({ error: 'projectId is required.' });
  }

  const { verifyAuth, hasServiceAccountCredentials, getAdminDb } = await import('./_lib/admin.js');
  if (!hasServiceAccountCredentials()) {
    console.error('[insight] Firebase Admin credentials are not configured.');
    return res.status(503).json({ error: 'AI insights are temporarily unavailable.' });
  }

  let project: Record<string, any>;
  let saved: SavedInsight | null;
  try {
    const db = getAdminDb();
    // The two reads don't depend on each other: the insight is keyed by the project id.
    const [projectSnap, savedInsight] = await Promise.all([
      db.collection('projects').doc(projectId).get(),
      readSavedInsight(db, projectId),
    ]);
    project = (projectSnap.exists ? projectSnap.data() : null) || ({} as Record<string, any>);
    saved = savedInsight;
    if (!projectSnap.exists || project.approvalStatus !== 'approved' || project.isSuspended === true) {
      // Same answer for missing, unapproved and suspended projects.
      return res.status(404).json({ error: 'Project not found.' });
    }
  } catch (err) {
    console.error('[insight] could not read the project:', err);
    return res.status(503).json({ error: 'AI insights are temporarily unavailable.' });
  }

  const contentHash = insightContentHash(project);
  const savedResponse = (stale: boolean) => ({
    review: saved!.review,
    impact: saved!.impact,
    suggestion: saved!.suggestion,
    model: saved!.model,
    generatedAt: saved!.generatedAt,
    ...(stale && { stale: true }),
  });

  if (saved && saved.contentHash === contentHash) {
    return res.status(200).json({ ...savedResponse(false), cached: true });
  }

  // Cache miss from here on. Writing a new insight costs a model call, so that
  // needs a signed-in user; a signed-out visitor can still be shown an older one.
  let uid: string | null = null;
  try {
    uid = (await verifyAuth(req)).uid;
  } catch {
    uid = null;
  }
  if (!uid) {
    if (saved) return res.status(200).json(savedResponse(true));
    return res.status(401).json({ error: 'Sign in to generate an AI insight.' });
  }

  if (!insightLimiter.check(uid)) {
    if (saved) return res.status(200).json(savedResponse(true));
    return res.status(429).json({ error: 'Too many AI requests this hour. Please try again later.' });
  }

  const provider = resolveAiProvider();
  if (!provider) {
    if (saved) return res.status(200).json(savedResponse(true));
    return res.status(503).json({ error: 'AI insights are not configured on this deployment.' });
  }

  const prompt = buildProjectInsightPrompt({
    title: project.title,
    description: project.description,
    techStack: project.techStack,
    category: project.category,
  });

  try {
    const text = await generateStructuredJson({
      prompt,
      jsonSchema: INSIGHT_SCHEMA,
      maxOutputTokens: 1024,
    });
    const insight = parseInsightResponse(text);
    if (!insight) throw new Error('model returned an unusable payload');

    const generatedAt = new Date().toISOString();
    await saveInsight(getAdminDb(), projectId, {
      ...insight,
      model: provider.model,
      provider: provider.name,
      contentHash,
      generatedAt,
    });
    return res.status(200).json({ ...insight, model: provider.model, generatedAt, cached: false });
  } catch (err) {
    // Never retried on another provider. A previously saved insight (for an
    // earlier version of the project) is better than nothing.
    console.error('[insight] AI call failed:', err);
    if (saved) return res.status(200).json(savedResponse(true));
    return res.status(503).json({ error: TRY_AGAIN_LATER });
  }
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const body = typeof req.body === 'string'
    ? (() => { try { return JSON.parse(req.body); } catch { return null; } })()
    : req.body;

  if (body?.action === 'describe') {
    return handleDescribe(req, res, body);
  }
  return handleInsight(req, res, body);
}
