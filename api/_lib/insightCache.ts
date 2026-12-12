// Saved AI insights: projectInsights/{projectId}.
//
// An insight is generated once per version of a project and reused from then on,
// so model cost grows with the number of projects, not with page views. The
// `contentHash` records which version it was written for; when the project's
// title, description or tech stack changes the hash no longer matches and the
// server regenerates.
//
// Only the server writes here (firestore.rules); anyone may read.

import { createHash } from 'node:crypto';

const COLLECTION = 'projectInsights';

export interface SavedInsight {
  review: string;
  impact: string;
  suggestion: string;
  /** Model that wrote it, e.g. "llama-3.3-70b-versatile". */
  model: string;
  provider: string;
  contentHash: string;
  /** ISO string. */
  generatedAt: string;
}

const asText = (value: unknown) => (typeof value === 'string' ? value : '');

/** Everything an insight is written from: title, description and tech stack. */
export function insightContentHash(project: { title?: unknown; description?: unknown; techStack?: unknown }): string {
  const techList = Array.isArray(project.techStack)
    ? project.techStack.filter((t): t is string => typeof t === 'string')
    : typeof project.techStack === 'string'
      ? project.techStack.split(',')
      : [];

  const canonical = JSON.stringify({
    title: asText(project.title).trim(),
    description: asText(project.description).replace(/\r\n/g, '\n').trim(),
    // Order doesn't change what the project is built with, so sort before hashing.
    techStack: Array.from(new Set(techList.map((t) => t.trim()).filter(Boolean))).sort(),
  });
  return createHash('sha256').update(canonical).digest('hex');
}

/**
 * The saved insight for a project, or null when there is none (or it can't be
 * read — a cache problem must never block the page, it just means "not cached").
 */
export async function readSavedInsight(db: FirebaseFirestore.Firestore, projectId: string): Promise<SavedInsight | null> {
  try {
    const snap = await db.collection(COLLECTION).doc(projectId).get();
    if (!snap.exists) return null;
    const d = snap.data() || {};
    if (typeof d.review !== 'string' || typeof d.impact !== 'string' || typeof d.suggestion !== 'string') return null;
    return {
      review: d.review,
      impact: d.impact,
      suggestion: d.suggestion,
      model: asText(d.model),
      provider: asText(d.provider),
      contentHash: asText(d.contentHash),
      generatedAt: toIso(d.generatedAt),
    };
  } catch (err) {
    console.warn('[insight] could not read the saved insight:', err);
    return null;
  }
}

/** Writes the insight for the project. Returns false if the save failed; the caller still has the result. */
export async function saveInsight(db: FirebaseFirestore.Firestore, projectId: string, insight: SavedInsight): Promise<boolean> {
  try {
    await db.collection(COLLECTION).doc(projectId).set(insight);
    return true;
  } catch (err) {
    console.error('[insight] could not save the insight:', err);
    return false;
  }
}

function toIso(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && typeof (value as { toDate?: unknown }).toDate === 'function') {
    try {
      return (value as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return '';
    }
  }
  return '';
}
