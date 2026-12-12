import { describe, it, expect, vi } from 'vitest';
import { insightContentHash, readSavedInsight, saveInsight, type SavedInsight } from '../../api/_lib/insightCache';

// projectInsights/{projectId}: one AI insight per version of a project. The hash
// says which version it was written for; a cache that can't be read is a miss.

const project = {
  title: 'Shuttle Tracker',
  description: 'Live ETAs for campus shuttles.',
  techStack: ['React', 'Node.js'],
};

const saved: SavedInsight = {
  review: 'Clear pipeline.',
  impact: 'Students stop guessing.',
  suggestion: 'Cache the timetable.',
  model: 'llama-3.3-70b-versatile',
  provider: 'groq',
  contentHash: 'abc',
  generatedAt: '2026-12-12T09:00:00.000Z',
};

/** A Firestore stand-in with just the two collections and calls the cache module makes. */
function fakeDb(docs: Record<string, Record<string, any> | Error> = {}) {
  const store: Record<string, Record<string, any>> = { projects: {}, projectInsights: {} };
  for (const [path, data] of Object.entries(docs)) {
    const [name, id] = path.split('/');
    if (!(data instanceof Error)) store[name][id] = data;
  }
  const db = {
    collection: (name: string) => ({
      doc: (id: string) => ({
        get: async () => {
          const hit = docs[`${name}/${id}`];
          if (hit instanceof Error) throw hit;
          return id in store[name] ? { exists: true, data: () => store[name][id] } : { exists: false, data: () => undefined };
        },
        set: async (data: Record<string, any>) => {
          const hit = docs[`${name}/${id}`];
          if (hit instanceof Error) throw hit;
          store[name][id] = data;
        },
      }),
    }),
  };
  return { db: db as any, store };
}

describe('insightContentHash', () => {
  it('is a stable hash of the same content', () => {
    expect(insightContentHash(project)).toBe(insightContentHash({ ...project }));
    expect(insightContentHash(project)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('changes when the title, description or tech stack changes', () => {
    const base = insightContentHash(project);
    expect(insightContentHash({ ...project, title: 'Shuttle Tracker 2' })).not.toBe(base);
    expect(insightContentHash({ ...project, description: 'Something else.' })).not.toBe(base);
    expect(insightContentHash({ ...project, techStack: ['React', 'Node.js', 'Firebase'] })).not.toBe(base);
  });

  it('ignores differences that do not change the project', () => {
    const base = insightContentHash(project);
    // Tech stack order, surrounding space, duplicate tags, line endings.
    expect(insightContentHash({ ...project, techStack: ['Node.js', 'React'] })).toBe(base);
    expect(insightContentHash({ ...project, title: '  Shuttle Tracker  ' })).toBe(base);
    expect(insightContentHash({ ...project, techStack: ['React', 'React', 'Node.js'] })).toBe(base);
    expect(insightContentHash({ ...project, description: 'Live ETAs for campus shuttles.\r\nSecond line.' })).toBe(
      insightContentHash({ ...project, description: 'Live ETAs for campus shuttles.\nSecond line.' })
    );
  });

  it('accepts the tech stack as a list or a comma-separated string', () => {
    expect(insightContentHash({ ...project, techStack: 'React, Node.js' })).toBe(insightContentHash(project));
  });

  it('does not depend on fields that are not part of the insight', () => {
    const base = insightContentHash(project);
    expect(insightContentHash({ ...project, likes: 99, isSuspended: true, summary: 'x' } as any)).toBe(base);
  });

  it('handles missing fields without throwing', () => {
    expect(() => insightContentHash({})).not.toThrow();
    expect(() => insightContentHash({ techStack: undefined, title: null } as any)).not.toThrow();
  });
});

describe('readSavedInsight', () => {
  it('returns null when the project has no saved insight', async () => {
    expect(await readSavedInsight(fakeDb().db, 'p1')).toBeNull();
  });

  it('returns the saved insight', async () => {
    const { db } = fakeDb({ 'projectInsights/p1': saved });
    expect(await readSavedInsight(db, 'p1')).toEqual(saved);
  });

  it('converts a timestamp generatedAt to an ISO string', async () => {
    const { db } = fakeDb({
      'projectInsights/p1': { ...saved, generatedAt: { toDate: () => new Date('2026-12-12T09:00:00.000Z') } },
    });
    expect((await readSavedInsight(db, 'p1'))?.generatedAt).toBe('2026-12-12T09:00:00.000Z');
  });

  it('treats a malformed document as no insight', async () => {
    const { db } = fakeDb({ 'projectInsights/p1': { review: 'only one field' } });
    expect(await readSavedInsight(db, 'p1')).toBeNull();
  });

  it('a failed read is a cache miss, not an error', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { db } = fakeDb({ 'projectInsights/p1': new Error('offline') });
      expect(await readSavedInsight(db, 'p1')).toBeNull();
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
    }
  });
});

describe('saveInsight', () => {
  it('writes the insight under the project id', async () => {
    const { db, store } = fakeDb();
    expect(await saveInsight(db, 'p1', saved)).toBe(true);
    expect(store.projectInsights.p1).toEqual(saved);
  });

  it('replaces an older insight for the same project', async () => {
    const { db, store } = fakeDb({ 'projectInsights/p1': { ...saved, review: 'old' } });
    await saveInsight(db, 'p1', saved);
    expect(store.projectInsights.p1.review).toBe('Clear pipeline.');
    expect(Object.keys(store.projectInsights)).toEqual(['p1']);
  });

  it('reports a failed save instead of throwing: the caller still has the insight', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { db } = fakeDb({ 'projectInsights/p1': new Error('permission') });
      expect(await saveInsight(db, 'p1', saved)).toBe(false);
    } finally {
      error.mockRestore();
    }
  });
});
