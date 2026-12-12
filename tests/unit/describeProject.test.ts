import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const verifyAuth = vi.fn();
const fetchServerRepoContext = vi.fn();
const generateStructuredJson = vi.fn();
const resolveAiProvider = vi.fn();

class AuthError extends Error {
  status = 401;
  constructor(message: string) {
    super(message);
    this.name = 'AuthError';
  }
}

vi.mock('../../api/_lib/admin.js', () => ({
  verifyAuth: (...args: unknown[]) => verifyAuth(...args),
  AuthError,
  // Unused by the describe path but keep the module shape realistic.
  getAdminDb: () => { throw new Error('not implemented in test'); },
  hasServiceAccountCredentials: () => false,
  getVerifiedGitHubId: () => null,
}));

vi.mock('../../api/_lib/githubServer.js', () => ({
  fetchServerRepoContext: (...args: unknown[]) => fetchServerRepoContext(...args),
}));

vi.mock('../../api/_lib/aiProvider.js', () => ({
  resolveAiProvider: () => resolveAiProvider(),
  generateStructuredJson: (...args: unknown[]) => generateStructuredJson(...args),
  AiNotConfiguredError: class AiNotConfiguredError extends Error {},
}));

import handler from '../../api/insight';

function mockRes() {
  const res: any = { headers: {} as Record<string, string>, statusCode: 0, body: '' as any };
  res.setHeader = (k: string, v: string) => ((res.headers[k.toLowerCase()] = v), res);
  res.status = (c: number) => ((res.statusCode = c), res);
  res.json = (data: any) => ((res.body = data), res);
  return res;
}

async function call(body: any, method = 'POST') {
  const res = mockRes();
  await handler({ method, headers: {}, body } as any, res);
  return res;
}

const goodContext = {
  readme: '# Shuttle Tracker\nReal-time campus shuttle ETAs for students.',
  description: 'Campus shuttle tracker',
  language: 'TypeScript',
  topics: ['nextjs', 'gtfs'],
};

const goodModelJson = JSON.stringify({
  description: 'Real-time campus shuttle ETAs for GoUni students, built with Next.js and a GTFS feed.',
  summary: 'Shuttle Tracker plots campus shuttle routes in real time. It polls a GTFS feed and shows live ETAs per stop, replacing the guess-and-wait routine between lectures.',
});

describe('api/insight action=describe', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resolveAiProvider.mockReturnValue({ name: 'groq', model: 'llama-3.3-70b-versatile', apiKey: 'test' });
    verifyAuth.mockResolvedValue({ uid: 'user-123' });
    fetchServerRepoContext.mockResolvedValue(goodContext);
    generateStructuredJson.mockResolvedValue(goodModelJson);
  });

  afterEach(() => {
    vi.unstubAllEnvs?.();
  });

  it('rejects non-POST methods', async () => {
    const res = await call({}, 'GET');
    expect(res.statusCode).toBe(405);
  });

  it('rejects unauthenticated callers', async () => {
    verifyAuth.mockRejectedValue(new AuthError('bad token'));
    const res = await call({ action: 'describe', repoFullName: 'student/shuttle-tracker' });
    expect(res.statusCode).toBe(401);
    expect(fetchServerRepoContext).not.toHaveBeenCalled();
    expect(generateStructuredJson).not.toHaveBeenCalled();
  });

  it('rejects malformed repoFullName', async () => {
    for (const bad of ['noslash', 'a/b/c', 'owner /repo', '/repo', 'owner/', 'a'.repeat(200) + '/b']) {
      const res = await call({ action: 'describe', repoFullName: bad });
      expect(res.statusCode).toBe(400);
    }
    expect(generateStructuredJson).not.toHaveBeenCalled();
  });

  it('returns 503 when no AI provider is configured', async () => {
    resolveAiProvider.mockReturnValue(null);
    const res = await call({ action: 'describe', repoFullName: 'a/b' });
    expect(res.statusCode).toBe(503);
  });

  it('returns 422 when the repo cannot be read and no hints are given', async () => {
    fetchServerRepoContext.mockResolvedValue({ readme: null, description: null, language: null, topics: [] });
    const res = await call({ action: 'describe', repoFullName: 'a/b' });
    expect(res.statusCode).toBe(422);
  });

  it('still drafts from hints when the README is unreadable', async () => {
    fetchServerRepoContext.mockResolvedValue({ readme: null, description: null, language: null, topics: [] });
    const res = await call({ action: 'describe', repoFullName: 'a/b', title: 'Shuttle Tracker', techStack: 'React' });
    expect(res.statusCode).toBe(200);
    expect(generateStructuredJson).toHaveBeenCalledOnce();
  });

  it('returns a clamped draft on success', async () => {
    const res = await call({ action: 'describe', repoFullName: 'student/shuttle-tracker', title: 'Shuttle Tracker' });
    expect(res.statusCode).toBe(200);
    expect(res.body.description).toContain('shuttle');
    expect(res.body.summary.length).toBeGreaterThan(20);
    expect(res.body.usedReadme).toBe(true);
    expect(generateStructuredJson).toHaveBeenCalledOnce();
    const prompt = generateStructuredJson.mock.calls[0][0].prompt as string;
    expect(prompt).toContain('student/shuttle-tracker');
    expect(prompt).toContain('<readme>');
  });

  it('returns 503 with a try-again message when the model output is unusable', async () => {
    generateStructuredJson.mockResolvedValue('I cannot help with that.');
    const res = await call({ action: 'describe', repoFullName: 'a/b' });
    expect(res.statusCode).toBe(503);
    expect(res.body.error).toMatch(/try again/i);
  });

  it('returns 503 with a try-again message when the provider fails', async () => {
    generateStructuredJson.mockRejectedValue(new Error('boom'));
    const res = await call({ action: 'describe', repoFullName: 'a/b' });
    expect(res.statusCode).toBe(503);
    expect(res.body.error).toMatch(/try again/i);
  });
});
