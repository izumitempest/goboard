import { describe, it, expect, afterEach, vi } from 'vitest';
import { fetchGitHubRepoMetadata, readJsonOr } from '../../services/githubService';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const empty = (status: number) => new Response(null, { status });

afterEach(() => vi.unstubAllGlobals());

describe('importing a repo from GitHub', () => {
  it('works for an empty repo (no commits yet)', async () => {
    // What GitHub actually sends for a repo with no commits
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/languages')) return json({});
      if (url.includes('/commits')) return json({ message: 'Git Repository is empty.' }, 409);
      if (url.includes('/contributors')) return empty(204);
      return json({ id: 1, name: 'new-app', full_name: 'ada/new-app', html_url: 'https://github.com/ada/new-app', owner: { login: 'ada' }, pushed_at: '2026-12-10T09:00:00Z' });
    }));

    const { repoSummary, meta } = await fetchGitHubRepoMetadata('https://github.com/ada/new-app');
    expect(repoSummary.fullName).toBe('ada/new-app');
    expect(meta.contributors).toEqual([]);
    expect(meta.languages).toEqual([]);
    expect(meta.lastCommitMessage).toBeNull();
    expect(meta.lastCommitDate).toBe('2026-12-10T09:00:00Z');
  });
});

describe('readJsonOr', () => {
  it('returns the data, or the fallback for errors, empty and broken bodies', async () => {
    expect(await readJsonOr(json([1]), [])).toEqual([1]);
    expect(await readJsonOr(json({ message: 'x' }, 409), [])).toEqual([]);
    expect(await readJsonOr(empty(204), [])).toEqual([]);
    expect(await readJsonOr(new Response('', { status: 200 }), {})).toEqual({});
    expect(await readJsonOr(new Response('<html>', { status: 200 }), null)).toBeNull();
  });
});
