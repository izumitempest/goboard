// GitHub API addresses. Shared by the app, api/github.ts (which relays them with the
// site's key) and api/render.ts (which tells the browser to start the Build Journey's
// requests while the app is still loading), so all three always agree. Must not
// import other files.

export const GITHUB_API_BASE = 'https://api.github.com';

/** The site's relay: the browser's keyless GitHub requests go through it. */
export const GITHUB_PROXY_PATH = '/api/github';
/** Set on every answer the relay got from GitHub, so the app can tell it apart from a missing relay. */
export const GITHUB_PROXY_HEADER = 'x-goboard-github';

/** Accept headers the relay may send, by short name. */
export const GITHUB_ACCEPT = {
  json: 'application/vnd.github+json',
  raw: 'application/vnd.github.raw+json',
  star: 'application/vnd.github.star+json',
} as const;
export type GitHubAccept = keyof typeof GITHUB_ACCEPT;

/** Commits shown in the Build Journey: the app asks for 30 per page. */
export const TIMELINE_COMMITS_PER_PAGE = 30;

export const repoPath = (owner: string, repo: string) => `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

export function repoCommitsPath(owner: string, repo: string, page: number, perPage: number): string {
  return `${repoPath(owner, repo)}/commits?per_page=${perPage}&page=${page}`;
}

export function repoPullsPath(owner: string, repo: string): string {
  return `${repoPath(owner, repo)}/pulls?state=all&sort=created&direction=desc&per_page=10`;
}

/** The relay's address for a GitHub API path such as "/repos/a/b/commits?page=1". */
export function githubProxyUrl(path: string, accept: GitHubAccept = 'json'): string {
  return `${GITHUB_PROXY_PATH}?path=${encodeURIComponent(path)}${accept === 'json' ? '' : `&accept=${accept}`}`;
}
