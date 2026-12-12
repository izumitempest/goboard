// GitHub's "Merge pull request" commits repeat the PR's title, so shown as ordinary
// commits they look like a second copy of the work. The Build Journey shows them as
// one "Merged PR" entry instead.

export interface MergedPullRequest {
  number: number;
  /** "owner/branch" as GitHub writes it, e.g. "ada/fix-login". */
  branch: string;
  /** The PR title (the merge commit's first non-empty line after the heading). */
  title: string;
}

const MERGE_PR_HEADING = /^Merge pull request #(\d+) from (\S+)/;

/**
 * The PR a merge commit merged, or null for any other commit. GitHub merge commits
 * have two parents; when the parent count is known and is 1, it's never a merge.
 */
export function parseMergedPullRequest(message: string, parentCount?: number): MergedPullRequest | null {
  if (parentCount !== undefined && parentCount < 2) return null;
  const lines = String(message || '').split('\n');
  const heading = lines[0].trim().match(MERGE_PR_HEADING);
  if (!heading) return null;
  const title = lines.slice(1).map((l) => l.trim()).find(Boolean) || `Pull request #${heading[1]}`;
  return { number: Number(heading[1]), branch: heading[2], title };
}

/** First line of a commit message, and the rest (trimmed; empty when there's none). */
export function splitCommitMessage(message: string): { subject: string; body: string } {
  const [subject = '', ...rest] = String(message || '').split('\n');
  return { subject: subject.trim() || 'Update', body: rest.join('\n').trim() };
}
