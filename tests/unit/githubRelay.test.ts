import { describe, it, expect, afterEach, vi } from 'vitest';
import relay, { githubUrlFor, cacheControlFor } from '../../api/_lib/githubProxy';
import { githubGet } from '../../services/githubService';
import { GITHUB_PROXY_HEADER, githubProxyUrl } from '../../shared/githubApi';

function mockRes() {
  const res: any = { statusCode: 0, body: undefined, headers: {} as Record<string, string> };
  res.status = (c: number) => ((res.statusCode = c), res);
  res.json = (b: unknown) => ((res.body = b), res);
  res.send = (b: unknown) => ((res.body = b), res);
  res.end = () => res;
  res.setHeader = (k: string, v: string) => ((res.headers[k.toLowerCase()] = v), res);
  return res;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('the GitHub relay only relays what the app uses', () => {
  it('accepts the app’s addresses', () => {
    for (const path of [
      '/repos/ada/new-app',
      '/repos/ada/new-app/commits?per_page=30&page=1',
      '/repos/ada/new-app/pulls?state=all&sort=created&direction=desc&per_page=10',
      '/repos/ada/new-app/languages',
      '/repos/ada/new-app/contributors?per_page=25',
      '/repos/ada/new-app/readme',
      '/repos/ada/new-app/stargazers?per_page=12',
      '/repos/ada/new.app_2/commits?author=ada&per_page=4',
      '/users/ada',
      '/users/ada/repos?sort=pushed&direction=desc&per_page=100&page=2&type=all',
      '/users/ada/events/public?per_page=100',
    ]) {
      expect(githubUrlFor(path), path).toBe(`https://api.github.com${path}`);
    }
  });

  it('refuses anything else', () => {
    for (const path of [
      undefined,
      '',
      '/user',
      '/user/repos',
      '/graphql',
      '/repos/ada/new-app/issues',
      '/repos/ada/new-app/contents/secret.txt',
      '/repos/ada/new-app/../../user',
      '/repos/ada%2F..%2F..%2Fuser/x',
      '/orgs/acme/members',
      'https://evil.example/repos/ada/x',
      '//evil.example/repos/ada/x',
      '/repos/ada/new-app/commits?access_token=x',
      '/users/ada?' + 'a'.repeat(400),
    ]) {
      expect(githubUrlFor(path), String(path)).toBeNull();
    }
  });

  it('caches good answers briefly and never caches rate limits', () => {
    expect(cacheControlFor(200)).toContain('s-maxage=120');
    expect(cacheControlFor(404)).toContain('s-maxage=60');
    expect(cacheControlFor(403)).toBe('no-store');
    expect(cacheControlFor(429)).toBe('no-store');
    expect(cacheControlFor(502)).toBe('no-store');
  });

  it('sends the site’s key to GitHub and passes the answer back', async () => {
    vi.stubEnv('GITHUB_TOKEN', ' site-key \n');
    const upstream = vi.fn(async () => new Response('[{"sha":"abc"}]', { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', upstream);
    const res = mockRes();
    await relay({ method: 'GET', query: { path: '/repos/ada/x/commits?per_page=1' } }, res);
    expect(upstream).toHaveBeenCalledWith('https://api.github.com/repos/ada/x/commits?per_page=1', expect.anything());
    const sent = (upstream.mock.calls[0] as any)[1].headers;
    expect(sent.Authorization).toBe('Bearer site-key');
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('[{"sha":"abc"}]');
    expect(res.headers[GITHUB_PROXY_HEADER]).toBe('1');
    expect(res.headers['cache-control']).toContain('s-maxage=120');
  });

  it('passes an empty repo’s 204 through with no body', async () => {
    vi.stubEnv('GITHUB_TOKEN', 'k');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
    const res = mockRes();
    await relay({ method: 'GET', query: { path: '/repos/ada/x/contributors' } }, res);
    expect(res.statusCode).toBe(204);
    expect(res.body).toBeUndefined();
  });

  it('refuses bad addresses, other methods, and stays out of the way with no key', async () => {
    const bad = mockRes();
    await relay({ method: 'GET', query: { path: '/user' } }, bad);
    expect(bad.statusCode).toBe(400);

    const post = mockRes();
    await relay({ method: 'POST', query: { path: '/users/ada' } }, post);
    expect(post.statusCode).toBe(405);

    vi.stubEnv('GITHUB_TOKEN', '');
    const noKey = mockRes();
    await relay({ method: 'GET', query: { path: '/users/ada' } }, noKey);
    expect(noKey.statusCode).toBe(503);
    expect(noKey.headers[GITHUB_PROXY_HEADER]).toBeUndefined();
  });
});

describe('githubGet in the app', () => {
  const relayed = (body: string, status = 200) => new Response(body, { status, headers: { [GITHUB_PROXY_HEADER]: '1' } });

  it('uses the relay when there is no user token', async () => {
    const f = vi.fn(async () => relayed('{"login":"ada"}'));
    vi.stubGlobal('fetch', f);
    const res = await githubGet('/users/ada');
    expect(await res.json()).toEqual({ login: 'ada' });
    expect(f).toHaveBeenCalledTimes(1);
    expect((f.mock.calls[0] as any)[0]).toBe(githubProxyUrl('/users/ada'));
  });

  it('passes GitHub’s own errors through from the relay (no second request)', async () => {
    const f = vi.fn(async () => relayed('{"message":"Not Found"}', 404));
    vi.stubGlobal('fetch', f);
    expect((await githubGet('/repos/ada/gone')).status).toBe(404);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('asks GitHub directly when the relay is missing or unreachable', async () => {
    // Local dev answers /api/github with the app's index.html
    const f = vi.fn(async (url: string) =>
      url.startsWith('/api/github') ? new Response('<!doctype html>', { status: 200 }) : new Response('{"login":"ada"}')
    );
    vi.stubGlobal('fetch', f);
    expect(await (await githubGet('/users/ada')).json()).toEqual({ login: 'ada' });
    expect((f.mock.calls[1] as any)[0]).toBe('https://api.github.com/users/ada');

    const g = vi.fn(async (url: string) => {
      if (url.startsWith('/api/github')) throw new TypeError('network');
      return new Response('[]');
    });
    vi.stubGlobal('fetch', g);
    expect((await githubGet('/repos/a/b/pulls')).ok).toBe(true);
  });

  it('goes straight to GitHub with the user’s own token', async () => {
    const f = vi.fn(async () => new Response('[]'));
    vi.stubGlobal('fetch', f);
    await githubGet('/repos/a/b/commits', 'user-token');
    const [url, init] = f.mock.calls[0] as any;
    expect(url).toBe('https://api.github.com/repos/a/b/commits');
    expect(init.headers.Authorization).toBe('Bearer user-token');
  });
});
