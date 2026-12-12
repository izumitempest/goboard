import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { injectPage, APP_DATA_ID } from '../../api/_lib/renderShell';
import { buildPage, plainData } from '../../api/render';

vi.mock('../../services/firestoreService', () => ({
  projectFromData: (id: string, d: any) => ({ id, slug: d.slug, title: d.title, updates: d.updates || [] }),
}));

const SHELL = '<html><head><title>x</title><!--seo:start--><!--seo:end--></head><body><div id="root"></div></body></html>';

const ts = (iso: string) => ({ toDate: () => new Date(iso) });

function fakeDb(project: any) {
  const doc = (exists: boolean, id: string, data: any) => ({ exists, id, data: () => data });
  return {
    collection: (name: string) => ({
      where: () => ({ limit: () => ({ get: async () => ({ docs: name === 'projects' && project ? [doc(true, 'p1', project)] : [] }) }) }),
      doc: (id: string) => ({ get: async () => (name === 'users' ? doc(true, id, { displayName: 'Ada Obi', handle: 'ada' }) : doc(false, id, null)) }),
    }),
  };
}

describe('project page data', () => {
  beforeEach(() => vi.stubEnv('GITHUB_TOKEN', 'test-token'));
  afterEach(() => vi.unstubAllEnvs());

  const project = {
    slug: 'script-runner',
    title: 'Script </script><script>alert(1)</script> Runner',
    approvalStatus: 'approved',
    authorUid: 'u1',
    repoUrl: 'https://github.com/ada/runner',
    datePosted: ts('2026-12-01T10:00:00Z'),
    updates: [{ id: 'u', content: 'hi', date: '2026-12-02T00:00:00Z' }],
  };

  it('carries the project, with dates as strings, and preloads its GitHub requests', async () => {
    const page = (await buildPage(fakeDb(project), 'https://goboard.test', 'project', 'script-runner'))!;
    expect(page.appData).toMatchObject({ kind: 'project', id: 'p1', data: { slug: 'script-runner', datePosted: '2026-12-01T10:00:00.000Z' } });
    expect(page.preloadFetches).toEqual([
      '/api/github?path=%2Frepos%2Fada%2Frunner%2Fcommits%3Fper_page%3D30%26page%3D1',
      '/api/github?path=%2Frepos%2Fada%2Frunner%2Fpulls%3Fstate%3Dall%26sort%3Dcreated%26direction%3Ddesc%26per_page%3D10',
    ]);
  });

  it('preloads nothing when the site has no GitHub key', async () => {
    vi.stubEnv('GITHUB_TOKEN', '');
    const page = (await buildPage(fakeDb(project), 'https://goboard.test', 'project', 'script-runner'))!;
    expect(page.preloadFetches).toBeUndefined();
  });

  it('never sends unapproved or suspended projects', async () => {
    expect(await buildPage(fakeDb({ ...project, approvalStatus: 'pending' }), 'https://goboard.test', 'project', 'x')).toBeNull();
    expect(await buildPage(fakeDb({ ...project, isSuspended: true }), 'https://goboard.test', 'project', 'x')).toBeNull();
  });

  it("puts it in the HTML so a title can't break out of the script tag", async () => {
    const page = (await buildPage(fakeDb(project), 'https://goboard.test', 'project', 'script-runner'))!;
    const html = injectPage(SHELL, page);
    const block = html.match(new RegExp(`<script type="application/json" id="${APP_DATA_ID}">([\\s\\S]*?)</script>`))!;
    expect(JSON.parse(block[1]).data.title).toBe(project.title);
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('<link rel="preload" as="fetch" crossorigin="anonymous" href="/api/github?path=%2Frepos%2Fada%2Frunner%2Fcommits%3Fper_page%3D30%26page%3D1" />');
  });

  it('converts Timestamps anywhere in the data', () => {
    expect(plainData({ a: [{ at: ts('2026-01-01T00:00:00Z') }], n: null, s: 'x' })).toEqual({ a: [{ at: '2026-01-01T00:00:00.000Z' }], n: null, s: 'x' });
  });
});

describe('readEmbeddedProject', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  async function withPageData(data: unknown) {
    vi.stubGlobal('document', { getElementById: (id: string) => (id === APP_DATA_ID ? { textContent: JSON.stringify(data) } : null) });
    return import('../../services/embeddedData');
  }

  it('returns the project for its slug or id, and nothing for another page', async () => {
    const mod = await withPageData({ kind: 'project', id: 'p1', data: { slug: 'script-runner', title: 'Runner' } });
    expect(mod.readEmbeddedProject('script-runner')?.title).toBe('Runner');
    expect(mod.readEmbeddedProject('p1')?.id).toBe('p1');
    expect(mod.readEmbeddedProject('other')).toBeNull();
    expect(mod.hasEmbeddedProjectFor('/project/script-runner')).toBe(true);
    expect(mod.hasEmbeddedProjectFor('/project/other')).toBe(false);
    expect(mod.hasEmbeddedProjectFor('/browse')).toBe(false);
  });

  it('copes with no data or broken data', async () => {
    let mod = await withPageData(undefined);
    expect(mod.readEmbeddedProject('p1')).toBeNull();
    vi.resetModules();
    vi.stubGlobal('document', { getElementById: () => ({ textContent: '{not json' }) });
    mod = await import('../../services/embeddedData');
    expect(mod.readEmbeddedProject('p1')).toBeNull();
  });
});
