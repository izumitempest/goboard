import {
  GitHubProfileData,
  GitHubRepoSummary,
  GitHubRecentCommit,
  GitHubLanguageStat,
  ProjectGitHubMeta,
  ProjectContributor,
  GitHubPullRequestItem,
  GitHubCommitItem,
} from '../types';

import {
  GITHUB_ACCEPT,
  GITHUB_API_BASE,
  GITHUB_PROXY_HEADER,
  githubProxyUrl,
  repoCommitsPath,
  repoPath,
  repoPullsPath,
  type GitHubAccept,
} from '../shared/githubApi';

// Reads an optional GitHub response, or returns the fallback. GitHub answers some
// requests with an empty body: contributors on an empty repo is "204 No Content",
// which counts as ok but makes .json() throw (Safari: "The string did not match
// the expected pattern").
export async function readJsonOr<T>(res: Response, fallback: T): Promise<T> {
  if (!res.ok || res.status === 204) return fallback;
  try {
    return (await res.json()) as T;
  } catch {
    return fallback;
  }
}

/**
 * GET a GitHub API path such as "/repos/a/b/commits?page=1".
 * With the user's own token it goes straight to GitHub (their own limit). Without one
 * it goes through the site's relay (api/github.ts), which uses the site's key and is
 * cached, instead of GitHub's 60 an hour shared by everyone on the same network. If the
 * relay isn't there (local dev, or no key set) it falls back to asking GitHub directly.
 */
export async function githubGet(path: string, accessToken?: string, accept: GitHubAccept = 'json'): Promise<Response> {
  const direct = () => {
    const headers = buildHeaders(accessToken) as Record<string, string>;
    headers.Accept = GITHUB_ACCEPT[accept];
    return fetch(`${GITHUB_API_BASE}${path}`, { headers });
  };
  if (accessToken) return direct();
  try {
    const res = await fetch(githubProxyUrl(path, accept));
    if (res.headers.get(GITHUB_PROXY_HEADER)) return res;
  } catch {
    // relay unreachable: ask GitHub directly
  }
  return direct();
}

function buildHeaders(accessToken?: string): HeadersInit {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
  };
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }
  return headers;
}

/**
 * Parses a GitHub repository URL or "owner/repo" string into { owner, repo }.
 */
export function parseGitHubRepoUrl(input: string): { owner: string; repo: string } | null {
  if (!input) return null;
  const trimmed = input.trim().replace(/\/+$/, '').replace(/\.git$/i, '');

  // Match full URL: https://github.com/owner/repo/...
  const urlMatch = trimmed.match(/(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s/#?]+)/i);
  if (urlMatch) {
    return { owner: urlMatch[1], repo: urlMatch[2] };
  }

  // Match shorthand: owner/repo
  const shortMatch = trimmed.match(/^([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)$/);
  if (shortMatch) {
    return { owner: shortMatch[1], repo: shortMatch[2] };
  }

  return null;
}

/**
 * Whether two GitHub links point at the same repository. False when either one
 * isn't a repository link (yet), so a half-typed URL counts as "a different repo".
 */
export function sameGitHubRepo(a?: string | null, b?: string | null): boolean {
  const pa = a ? parseGitHubRepoUrl(a) : null;
  const pb = b ? parseGitHubRepoUrl(b) : null;
  return !!pa && !!pb && pa.owner.toLowerCase() === pb.owner.toLowerCase() && pa.repo.toLowerCase() === pb.repo.toLowerCase();
}

/**
 * Fetches a user's GitHub profile, public repositories, language breakdown,
 * and 30-day coding activity (commits & active coding days).
 */
export async function fetchGitHubUserBundle(
  params: { username?: string; accessToken?: string; customPinnedRepoNames?: string[] },
  isVerifiedOAuth = false,
  previousRewardedDate?: string | null
): Promise<GitHubProfileData> {
  const headers = buildHeaders(params.accessToken);

  // 1. Fetch user profile
  const userEndpoint =
    params.accessToken && !params.username
      ? `${GITHUB_API_BASE}/user`
      : `${GITHUB_API_BASE}/users/${encodeURIComponent((params.username || '').trim())}`;

  const userRes =
    params.accessToken && !params.username
      ? await fetch(userEndpoint, { headers })
      : await githubGet(`/users/${encodeURIComponent((params.username || '').trim())}`, params.accessToken);
  if (!userRes.ok) {
    if (userRes.status === 404) {
      throw new Error('GitHub user not found. Please check the username.');
    }
    if (userRes.status === 403) {
      throw new Error('GitHub API rate limit reached. Please try again in a few minutes.');
    }
    throw new Error(`Failed to fetch GitHub profile (${userRes.status})`);
  }

  const userData = await userRes.json();
  const login: string = userData.login;

  // 2. Fetch public repositories sorted strictly by latest push date (so active work is always prioritized)
  // and recent public events in parallel
  const [reposRes, eventsRes] = await Promise.all([
    githubGet(`/users/${encodeURIComponent(login)}/repos?sort=pushed&direction=desc&per_page=60&type=owner`, params.accessToken),
    githubGet(`/users/${encodeURIComponent(login)}/events/public?per_page=100`, params.accessToken),
  ]);

  const rawRepos: any[] = await readJsonOr(reposRes, []);
  const rawEvents: any[] = await readJsonOr(eventsRes, []);

  // 3. Detect pinned repositories
  const pinnedNamesSet = new Set<string>();

  // If user previously pinned repos manually or passed them in params
  if (Array.isArray(params.customPinnedRepoNames)) {
    params.customPinnedRepoNames.forEach((n) => {
      if (n) pinnedNamesSet.add(n.toLowerCase().trim());
    });
  }

  // If an OAuth access token is available, query GitHub GraphQL for user's official pinned repositories
  if (params.accessToken) {
    try {
      const gqlRes = await fetch(`${GITHUB_API_BASE}/graphql`, {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          query: `query($login: String!) {
            user(login: $login) {
              pinnedItems(first: 6, types: REPOSITORY) {
                nodes {
                  ... on Repository {
                    name
                  }
                }
              }
            }
          }`,
          variables: { login },
        }),
      });
      if (gqlRes.ok) {
        const gqlData = await gqlRes.json();
        const nodes = gqlData?.data?.user?.pinnedItems?.nodes;
        if (Array.isArray(nodes)) {
          nodes.forEach((n: any) => {
            if (n?.name) pinnedNamesSet.add(String(n.name).toLowerCase().trim());
          });
        }
      }
    } catch (gqlErr) {
      console.warn('Could not query pinned repositories via GraphQL:', gqlErr);
    }
  }

  // 4. Compute total stars, language breakdown, and map repositories
  let totalStars = 0;
  const langCountMap: Record<string, number> = {};

  const mappedRepos: GitHubRepoSummary[] = rawRepos
    .filter((r) => !r.fork)
    .map((r) => {
      const stars = Number(r.stargazers_count) || 0;
      totalStars += stars;
      if (r.language) {
        langCountMap[r.language] = (langCountMap[r.language] || 0) + 1;
      }
      const repoNameLower = String(r.name || '').toLowerCase().trim();
      const isPinned = pinnedNamesSet.has(repoNameLower);
      const pushedAt = r.pushed_at || r.updated_at || new Date().toISOString();

      return {
        id: r.id,
        name: r.name,
        fullName: r.full_name,
        htmlUrl: r.html_url,
        description: r.description || null,
        language: r.language || null,
        stargazersCount: stars,
        forksCount: Number(r.forks_count) || 0,
        openIssuesCount: Number(r.open_issues_count) || 0,
        topics: Array.isArray(r.topics) ? r.topics.slice(0, 6) : [],
        updatedAt: r.updated_at || new Date().toISOString(),
        pushedAt,
        isPinned,
        homepage: r.homepage ? String(r.homepage).trim() : null,
      };
    });

  const totalLangRepos = Object.values(langCountMap).reduce((sum, n) => sum + n, 0) || 1;
  const topLanguages: GitHubLanguageStat[] = Object.entries(langCountMap)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name, count]) => ({
      name,
      count,
      percentage: Math.round((count / totalLangRepos) * 100),
    }));

  // Sort repos: Pinned repositories ALWAYS come first, then sort by most recent push date!
  // No older star-heavy repositories can push actively developed repos off the display.
  const topRepos = [...mappedRepos]
    .sort((a, b) => {
      if (a.isPinned && !b.isPinned) return -1;
      if (!a.isPinned && b.isPinned) return 1;
      const timeA = new Date(a.pushedAt || a.updatedAt).getTime();
      const timeB = new Date(b.pushedAt || b.updatedAt).getTime();
      return timeB - timeA;
    })
    .slice(0, 8);

  // 5. Fetch recent commits across the top active repositories
  const recentCommitsList: GitHubRecentCommit[] = [];
  const reposToInspect = mappedRepos.slice(0, 4);

  if (reposToInspect.length > 0) {
    try {
      const commitPromises = reposToInspect.map(async (repo) => {
        try {
          const commitRes = await githubGet(
            `${repoPath(login, repo.name)}/commits?author=${encodeURIComponent(login)}&per_page=4`,
            params.accessToken
          );
          if (commitRes.ok) {
            const commitData: any[] = await commitRes.json();
            if (Array.isArray(commitData)) {
              return commitData.map((c) => ({
                repoName: repo.name,
                sha: c.sha ? String(c.sha).slice(0, 7) : '',
                message: c.commit?.message
                  ? String(c.commit.message).split('\n')[0].slice(0, 100)
                  : 'Update',
                date:
                  c.commit?.author?.date ||
                  c.commit?.committer?.date ||
                  new Date().toISOString(),
                url:
                  c.html_url ||
                  `https://github.com/${login}/${repo.name}/commit/${c.sha}`,
              }));
            }
          }
        } catch (e) {
          // Ignore individual repo commit fetch errors
        }
        return [];
      });

      const commitResults = await Promise.allSettled(commitPromises);
      for (const res of commitResults) {
        if (res.status === 'fulfilled' && Array.isArray(res.value)) {
          recentCommitsList.push(...res.value);
        }
      }

      // Sort commits descending by date and keep up to 6
      recentCommitsList.sort(
        (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
      );
    } catch (err) {
      console.warn('Error aggregating recent commits:', err);
    }
  }

  // 6. Calculate 30-day coding activity from public events
  const thirtyDaysAgoMs = Date.now() - 30 * 24 * 60 * 60 * 1000;
  let recentCommits30d = 0;
  const activeDaySet = new Set<string>();
  let lastActiveDate: string | null = null;

  for (const ev of rawEvents) {
    if (!ev?.created_at) continue;
    const createdMs = new Date(ev.created_at).getTime();
    const dateKey = ev.created_at.split('T')[0];

    const isCodingEvent =
      ev.type === 'PushEvent' ||
      ev.type === 'PullRequestEvent' ||
      ev.type === 'CreateEvent' ||
      ev.type === 'IssuesEvent' ||
      ev.type === 'ReleaseEvent';

    if (isCodingEvent && (!lastActiveDate || dateKey > lastActiveDate)) {
      lastActiveDate = dateKey;
    }

    if (createdMs >= thirtyDaysAgoMs && isCodingEvent) {
      activeDaySet.add(dateKey);
      if (ev.type === 'PushEvent') {
        const commitCount =
          typeof ev.payload?.size === 'number'
            ? ev.payload.size
            : Array.isArray(ev.payload?.commits)
            ? ev.payload.commits.length
            : 1;
        recentCommits30d += Math.max(1, commitCount);
      } else if (ev.type === 'PullRequestEvent' && ev.payload?.action === 'opened') {
        recentCommits30d += 1;
      }
    }
  }

  return {
    username: login.toLowerCase(),
    displayUsername: login,
    githubId: userData.id,
    avatarUrl: userData.avatar_url || '',
    profileUrl: userData.html_url || `https://github.com/${login}`,
    bio: userData.bio || null,
    publicRepos: Number(userData.public_repos) || mappedRepos.length,
    followers: Number(userData.followers) || 0,
    totalStars,
    topLanguages,
    recentCommits30d,
    activeCodingDays30d: activeDaySet.size,
    lastActiveDate,
    lastRewardedCodingDate: previousRewardedDate || null,
    isVerifiedOAuth,
    topRepos,
    recentCommitsList: recentCommitsList.slice(0, 6),
    customPinnedRepoNames: Array.from(pinnedNamesSet),
    lastSyncedAt: new Date().toISOString(),
  };
}

/**
 * Fetches live metadata, languages, latest commit, and contributors for a GitHub repository.
 */
export async function fetchGitHubRepoMetadata(
  repoUrlOrFullName: string,
  accessToken?: string
): Promise<{ repoSummary: GitHubRepoSummary; meta: ProjectGitHubMeta }> {
  const parsed = parseGitHubRepoUrl(repoUrlOrFullName);
  if (!parsed) {
    throw new Error('Invalid GitHub repository URL. Expected format: https://github.com/owner/repo');
  }

  const { owner, repo } = parsed;
  const base = repoPath(owner, repo);

  const [repoRes, langsRes, commitsRes, contributorsRes] = await Promise.all([
    githubGet(base, accessToken),
    githubGet(`${base}/languages`, accessToken),
    githubGet(`${base}/commits?per_page=1`, accessToken),
    githubGet(`${base}/contributors?per_page=25`, accessToken),
  ]);

  if (!repoRes.ok) {
    if (repoRes.status === 404) {
      throw new Error('GitHub repository not found or is private.');
    }
    if (repoRes.status === 403) {
      throw new Error('GitHub API rate limit reached. Please try again shortly.');
    }
    throw new Error(`Failed to fetch repository details (${repoRes.status})`);
  }

  const repoData = await repoRes.json();
  // An empty repo (no commits yet) answers 409 for commits and 204 for contributors
  const langsData: Record<string, number> = await readJsonOr(langsRes, {});
  const commitsData: any[] = await readJsonOr(commitsRes, []);
  const contributorsData: any[] = await readJsonOr(contributorsRes, []);

  const languages = Object.keys(langsData).slice(0, 6);
  const latestCommit = Array.isArray(commitsData) && commitsData.length > 0 ? commitsData[0] : null;

  const contributors: ProjectContributor[] = Array.isArray(contributorsData)
    ? contributorsData
        .filter((c) => c && c.login && c.type !== 'Bot')
        .slice(0, 20)
        .map((c) => ({
          githubUsername: String(c.login),
          githubAvatarUrl: c.avatar_url || '',
          githubProfileUrl: c.html_url || `https://github.com/${c.login}`,
          contributions: Number(c.contributions) || 1,
        }))
    : [];

  const repoSummary: GitHubRepoSummary = {
    id: repoData.id,
    name: repoData.name,
    fullName: repoData.full_name,
    htmlUrl: repoData.html_url,
    description: repoData.description || null,
    language: repoData.language || null,
    stargazersCount: Number(repoData.stargazers_count) || 0,
    forksCount: Number(repoData.forks_count) || 0,
    openIssuesCount: Number(repoData.open_issues_count) || 0,
    topics: Array.isArray(repoData.topics) ? repoData.topics : [],
    updatedAt: repoData.updated_at || new Date().toISOString(),
    homepage: repoData.homepage ? String(repoData.homepage).trim() : null,
  };

  const meta: ProjectGitHubMeta = {
    owner: repoData.owner?.login || owner,
    repo: repoData.name || repo,
    fullName: repoData.full_name || `${owner}/${repo}`,
    htmlUrl: repoData.html_url || `https://github.com/${owner}/${repo}`,
    stars: repoSummary.stargazersCount,
    forks: repoSummary.forksCount,
    openIssues: repoSummary.openIssuesCount,
    language: repoSummary.language,
    languages: languages.length > 0 ? languages : repoSummary.language ? [repoSummary.language] : [],
    lastCommitDate: latestCommit?.commit?.committer?.date || repoData.pushed_at || null,
    lastCommitMessage: latestCommit?.commit?.message
      ? String(latestCommit.commit.message).split('\n')[0].slice(0, 120)
      : null,
    contributors,
    lastSyncedAt: new Date().toISOString(),
  };

  return { repoSummary, meta };
}

/**
 * Fetches the complete list of a user's repositories from GitHub.
 * Returns up to 200 repositories sorted by latest push date (covers users with 60+ repos).
 * Includes personal repos, collaborator repos, organization repos, and forks.
 */
export async function fetchAllUserRepositories(
  username: string,
  accessToken?: string
): Promise<GitHubRepoSummary[]> {
  if (!username && !accessToken) return [];
  const headers = buildHeaders(accessToken);

  const fetchPage = async (page: number): Promise<any[]> => {
    const res = accessToken
      ? await fetch(
          `${GITHUB_API_BASE}/user/repos?sort=pushed&direction=desc&per_page=100&page=${page}&affiliation=owner,collaborator,organization_member`,
          { headers }
        )
      : await githubGet(`/users/${encodeURIComponent(username.trim())}/repos?sort=pushed&direction=desc&per_page=100&page=${page}&type=all`);
    if (!res.ok) {
      if (res.status === 404 || res.status === 403) return [];
      throw new Error(`Failed to fetch repositories (${res.status})`);
    }
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  };

  try {
    const page1 = await fetchPage(1);
    let allRaw = page1;
    // If first page has 100 items, fetch second page to cover 100+ repos
    if (page1.length === 100) {
      try {
        const page2 = await fetchPage(2);
        allRaw = [...page1, ...page2];
      } catch (err) {
        console.warn('Page 2 repo fetch skipped:', err);
      }
    }

    return allRaw.map((r: any) => {
      const stars = Number(r.stargazers_count) || 0;
      const pushedAt = r.pushed_at || r.updated_at || new Date().toISOString();
      return {
        id: r.id,
        name: r.name,
        fullName: r.full_name,
        htmlUrl: r.html_url,
        description: r.description || null,
        language: r.language || null,
        stargazersCount: stars,
        forksCount: Number(r.forks_count) || 0,
        openIssuesCount: Number(r.open_issues_count) || 0,
        topics: Array.isArray(r.topics) ? r.topics.slice(0, 6) : [],
        updatedAt: r.updated_at || new Date().toISOString(),
        pushedAt,
        isPinned: false,
        homepage: r.homepage ? String(r.homepage).trim() : null,
      };
    });
  } catch (err) {
    console.error('Failed to fetch user repositories:', err);
    return [];
  }
}

/**
 * Validates whether a given string is a valid HTTP or HTTPS URL.
 */
function isValidHttpUrl(str: string): boolean {
  try {
    const url = new URL(str);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Safely decodes a base64 encoded UTF-8 string.
 */
function decodeBase64Safe(b64: string): string {
  try {
    return decodeURIComponent(
      atob(b64.replace(/\s/g, ''))
        .split('')
        .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
        .join('')
    );
  } catch {
    return atob(b64.replace(/\s/g, ''));
  }
}

/**
 * Extracts a live demo or deployment URL from a repository's markdown content.
 */
export function extractDemoUrlFromMarkdown(markdown: string): string | null {
  if (!markdown) return null;

  // Pattern 1: [Live Demo](https://...) or [Demo](https://...) or [Website](https://...)
  const linkMatch = markdown.match(
    /\[(?:Live\s*Demo|Demo|Website|App|Live\s*App|Preview|Production|Deployed(?:\s*URL)?|Live\s*Link)\]\((https?:\/\/[^\s\)]+)\)/i
  );
  if (linkMatch && isValidHttpUrl(linkMatch[1])) {
    return linkMatch[1];
  }

  // Pattern 2: Live Demo: https://... or Website: https://...
  const textMatch = markdown.match(
    /(?:Live\s*Demo|Demo|Website|Live\s*App|Preview|Deployment|Deployed\s*at|Live\s*URL|Live\s*Site):\s*\[?(https?:\/\/[^\s\)\>\]]+)/i
  );
  if (textMatch && isValidHttpUrl(textMatch[1])) {
    return textMatch[1].replace(/[.,;:)]$/, '');
  }

  // Pattern 3: Common hosting platforms (Vercel, Netlify, Render, GitHub Pages, Fly, Railway)
  const hostMatch = markdown.match(
    /https?:\/\/[a-zA-Z0-9-]+\.(?:vercel\.app|netlify\.app|github\.io|onrender\.com|fly\.dev|railway\.app)(?:\/[^\s\)\>\]]*)?/i
  );
  if (hostMatch && isValidHttpUrl(hostMatch[0])) {
    return hostMatch[0].replace(/[.,;:)]$/, '');
  }

  return null;
}

/**
 * Extracts a clean, readable introductory summary from raw README markdown.
 * Skips headers, badges, images, and install commands.
 * Returns null if the README contains no substantial descriptive text.
 */
export function extractCleanSummaryFromMarkdown(markdown: string): string | null {
  if (!markdown || !markdown.trim()) return null;

  // Remove HTML comments
  let clean = markdown.replace(/<!--[\s\S]*?-->/g, '');

  // Remove code blocks
  clean = clean.replace(/```[\s\S]*?```/g, '');

  // Split into paragraphs by blank lines
  const paragraphs = clean.split(/\n\s*\n/);

  for (const para of paragraphs) {
    let text = para.trim();
    if (!text) continue;

    // If paragraph has headers, remove the header lines
    if (/^#+\s+/m.test(text)) {
      const nonHeaderLines = text
        .split('\n')
        .filter((l) => !/^#+\s+/.test(l.trim()))
        .join(' ')
        .trim();
      text = nonHeaderLines;
    }

    if (!text) continue;

    // Skip if paragraph is only badges or markdown image links: [![badge](url)](url)
    const strippedImages = text.replace(/!?\[.*?\]\(.*?\)/g, '').trim();
    if (strippedImages.length < 15) continue;

    // Strip inline markdown images
    text = text.replace(/!\[.*?\]\(.*?\)/g, '');

    // Convert markdown links [text](url) to just text
    text = text.replace(/\[(.*?)\]\(.*?\)/g, '$1');

    // Strip HTML tags
    text = text.replace(/<.*?>/g, '');

    // Strip bold/italics markers
    text = text.replace(/[*_~`]/g, '');

    // Normalize whitespace
    text = text.replace(/\s+/g, ' ').trim();

    // Skip common boilerplate lines
    if (/^(table of contents|contents|overview|about|description|summary):?$/i.test(text)) continue;
    if (/^(npm\s+(?:install|i|run)|yarn\s+(?:add|install)|pnpm\s+(?:add|install)|git\s+clone|pip\s+install)/i.test(text)) continue;
    if (/^(license|contributing|acknowledgments|author|authors):?/i.test(text)) continue;

    // Check if substantial enough to be a genuine description (at least 25 characters)
    if (text.length >= 25) {
      if (text.length > 350) {
        const truncated = text.slice(0, 350);
        const lastSpace = truncated.lastIndexOf(' ');
        return (lastSpace > 250 ? truncated.slice(0, lastSpace) : truncated) + '...';
      }
      return text;
    }
  }

  return null;
}

/**
 * Fetches the raw README.md for a repository and extracts:
 * 1. A clean, human-readable summary/description (or null if empty/missing).
 * 2. An extracted live deployed URL if present (or null).
 */
export async function fetchGitHubRepoReadmeSummary(
  owner: string,
  repo: string,
  accessToken?: string
): Promise<{ description: string | null; demoUrl: string | null }> {
  let rawMarkdown = '';

  // 1. Try GitHub API for README
  try {
    const apiRes = await githubGet(`${repoPath(owner, repo)}/readme`, accessToken, 'raw');

    if (apiRes.ok) {
      const contentType = apiRes.headers.get('content-type') || '';
      if (contentType.includes('json')) {
        const json = await apiRes.json();
        if (json?.content && json?.encoding === 'base64') {
          rawMarkdown = decodeBase64Safe(json.content);
        } else if (typeof json === 'string') {
          rawMarkdown = json;
        }
      } else {
        rawMarkdown = await apiRes.text();
      }
    }
  } catch (err) {
    // API attempt failed, fallback to raw.githubusercontent.com
  }

  // 2. Fallback to raw.githubusercontent.com if API was empty or rate-limited
  if (!rawMarkdown.trim()) {
    const branches = ['main', 'master', 'HEAD'];
    for (const b of branches) {
      try {
        const rawRes = await fetch(
          `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${b}/README.md`
        );
        if (rawRes.ok) {
          rawMarkdown = await rawRes.text();
          if (rawMarkdown.trim()) break;
        }
      } catch {
        // try next branch
      }
    }
  }

  if (!rawMarkdown.trim()) {
    return { description: null, demoUrl: null };
  }

  // 3. Extract deployed link from README
  const demoUrl = extractDemoUrlFromMarkdown(rawMarkdown);

  // 4. Extract clean readable description from README
  const description = extractCleanSummaryFromMarkdown(rawMarkdown);

  return { description, demoUrl };
}

/**
 * Fetches recent Pull Requests (open, merged, closed) for a GitHub repository.
 */
export async function fetchRepoPullRequests(
  repoUrlOrFullName: string,
  accessToken?: string
): Promise<GitHubPullRequestItem[]> {
  const parsed = parseGitHubRepoUrl(repoUrlOrFullName);
  if (!parsed) return [];

  const { owner, repo } = parsed;

  try {
    const res = await githubGet(repoPullsPath(owner, repo), accessToken);

    if (!res.ok) return [];
    const data: any[] = await res.json();
    if (!Array.isArray(data)) return [];

    return data.map((pr) => ({
      id: Number(pr.id) || pr.number,
      number: Number(pr.number),
      title: String(pr.title || 'Pull Request'),
      state: pr.state === 'open' ? 'open' : 'closed',
      merged: Boolean(pr.merged_at),
      htmlUrl: pr.html_url || `https://github.com/${owner}/${repo}/pull/${pr.number}`,
      authorUsername: pr.user?.login || 'contributor',
      authorAvatarUrl: pr.user?.avatar_url || '',
      authorProfileUrl: pr.user?.html_url || `https://github.com/${pr.user?.login || ''}`,
      createdAt: pr.created_at || new Date().toISOString(),
      mergedAt: pr.merged_at || null,
    }));
  } catch (err) {
    console.warn('fetchRepoPullRequests failed:', err);
    return [];
  }
}

// In-memory cache for repository commits to prevent spamming GitHub API
const repoCommitsCache = new Map<string, { timestamp: number; commits: GitHubCommitItem[]; hasMore?: boolean }>();
const COMMITS_CACHE_TTL_MS = 3 * 60 * 1000; // 3 minutes

// The newest page is also kept in localStorage, so a project opened again shows its
// commits at once while a fresh copy loads, instead of waiting ~2s for GitHub.
const SAVED_COMMITS_PREFIX = 'goboard_commits:';
const SAVED_COMMITS_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function savedCommitsKey(owner: string, repo: string, size: number) {
  return `${SAVED_COMMITS_PREFIX}${owner.toLowerCase()}/${repo.toLowerCase()}:${size}`;
}

function saveCommitsPage(owner: string, repo: string, size: number, page: RepoCommitsPage) {
  try {
    localStorage.setItem(savedCommitsKey(owner, repo, size), JSON.stringify({ at: Date.now(), ...page }));
  } catch {
    // Storage full or blocked (private browsing): the in-memory cache still works
  }
}

/**
 * The newest page of commits saved from an earlier visit, or null. Synchronous, so the
 * timeline can show it on its first render; call fetchRepoCommitsPage to refresh.
 */
export function peekSavedRepoCommits(repoUrl: string, perPage: number = 30): RepoCommitsPage | null {
  const parsed = parseGitHubRepoUrl(repoUrl);
  if (!parsed) return null;
  const size = Math.max(1, Math.min(perPage, 100));
  const memo = repoCommitsCache.get(`${parsed.owner.toLowerCase()}/${parsed.repo.toLowerCase()}:p1:${size}`);
  if (memo) return { commits: memo.commits, hasMore: !!memo.hasMore };
  try {
    const raw = localStorage.getItem(savedCommitsKey(parsed.owner, parsed.repo, size));
    if (!raw) return null;
    const saved = JSON.parse(raw);
    if (!saved || !Array.isArray(saved.commits) || Date.now() - Number(saved.at) > SAVED_COMMITS_MAX_AGE_MS) return null;
    return { commits: saved.commits, hasMore: !!saved.hasMore };
  } catch {
    return null;
  }
}

/**
 * Fetches recent commits for a public GitHub repository.
 * Useful for displaying live git activity alongside or as project build journey updates.
 */
function mapGitHubCommit(c: any, owner: string, repo: string): GitHubCommitItem {
  const sha = String(c.sha || '');
  const rawMessage = String(c.commit?.message || 'Update');
  const authorName =
    c.author?.login ||
    c.commit?.author?.name ||
    c.commit?.committer?.name ||
    'Developer';
  return {
    sha,
    shortSha: sha.slice(0, 7) || 'commit',
    message: rawMessage,
    authorName,
    authorUsername: c.author?.login || undefined,
    authorAvatarUrl: c.author?.avatar_url || undefined,
    date: c.commit?.author?.date || c.commit?.committer?.date || new Date().toISOString(),
    htmlUrl: c.html_url || `https://github.com/${owner}/${repo}/commit/${sha}`,
    ...(Array.isArray(c.parents) && { parentCount: c.parents.length }),
  };
}

export interface RepoCommitsPage {
  commits: GitHubCommitItem[];
  /** True when GitHub reports an older page of commits. */
  hasMore: boolean;
}

/**
 * One page of a repository's commit history, newest first. Pages start at 1 and hold
 * up to 100 commits (GitHub's maximum), so the timeline can keep loading older history.
 */
export async function fetchRepoCommitsPage(
  repoUrl: string,
  page: number = 1,
  perPage: number = 30,
  accessToken?: string
): Promise<RepoCommitsPage> {
  const parsed = parseGitHubRepoUrl(repoUrl);
  if (!parsed) return { commits: [], hasMore: false };

  const { owner, repo } = parsed;
  const size = Math.max(1, Math.min(perPage, 100));
  const pageNum = Math.max(1, Math.floor(page));
  const cacheKey = `${owner.toLowerCase()}/${repo.toLowerCase()}:p${pageNum}:${size}`;
  const cached = repoCommitsCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < COMMITS_CACHE_TTL_MS) {
    return { commits: cached.commits, hasMore: !!cached.hasMore };
  }

  try {
    const res = await githubGet(repoCommitsPath(owner, repo, pageNum, size), accessToken);

    // 409 = empty repository; anything else non-OK we treat as "no commits".
    if (!res.ok) return { commits: [], hasMore: false };

    const data: any[] = await res.json();
    if (!Array.isArray(data)) return { commits: [], hasMore: false };

    const commits = data.map((c) => mapGitHubCommit(c, owner, repo));
    const hasMore = /rel="next"/.test(res.headers.get('link') || '');

    repoCommitsCache.set(cacheKey, { timestamp: Date.now(), commits, hasMore });
    if (pageNum === 1) saveCommitsPage(owner, repo, size, { commits, hasMore });
    return { commits, hasMore };
  } catch (err) {
    console.warn('fetchRepoCommitsPage failed:', err);
    return { commits: [], hasMore: false };
  }
}

/** The most recent commits (first page only). */
export async function fetchRepoRecentCommits(
  repoUrl: string,
  limit: number = 15,
  accessToken?: string
): Promise<GitHubCommitItem[]> {
  const { commits } = await fetchRepoCommitsPage(repoUrl, 1, limit, accessToken);
  return commits;
}

export type { GitHubCommitItem };

export interface GitHubStargazerItem {
  username: string;
  avatarUrl: string;
  profileUrl: string;
  starredAt?: string;
}

const repoStargazersCache = new Map<string, { timestamp: number; stargazers: GitHubStargazerItem[] }>();
const STARGAZERS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Fetches stargazers for a public GitHub repository.
 */
export async function fetchRepoStargazers(
  repoUrl: string,
  limit: number = 30,
  accessToken?: string
): Promise<GitHubStargazerItem[]> {
  const parsed = parseGitHubRepoUrl(repoUrl);
  if (!parsed) return [];

  const { owner, repo } = parsed;
  const cacheKey = `${owner.toLowerCase()}/${repo.toLowerCase()}:${limit}`;
  const cached = repoStargazersCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < STARGAZERS_CACHE_TTL_MS) {
    return cached.stargazers;
  }

  try {
    const res = await githubGet(`${repoPath(owner, repo)}/stargazers?per_page=${Math.min(limit, 50)}`, accessToken, 'star');

    if (!res.ok) return [];
    const data: any[] = await res.json();
    if (!Array.isArray(data)) return [];

    const stargazers: GitHubStargazerItem[] = data.map((item) => {
      const u = item.user || item;
      return {
        username: String(u.login || ''),
        avatarUrl: String(u.avatar_url || ''),
        profileUrl: String(u.html_url || `https://github.com/${u.login}`),
        starredAt: item.starred_at ? String(item.starred_at) : undefined,
      };
    });

    repoStargazersCache.set(cacheKey, { timestamp: Date.now(), stargazers });
    return stargazers;
  } catch (err) {
    console.warn('fetchRepoStargazers failed:', err);
    return [];
  }
}
