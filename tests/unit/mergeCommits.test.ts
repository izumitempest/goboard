import { describe, it, expect } from 'vitest';
import { parseMergedPullRequest, splitCommitMessage } from '../../utils/mergeCommits';

describe('parseMergedPullRequest', () => {
  const merge = 'Merge pull request #49 from MajestyChibuikem/commit-summaries\n\nfeat: commit summaries every two hours';

  it('reads the PR number, branch and title from a GitHub merge commit', () => {
    expect(parseMergedPullRequest(merge, 2)).toEqual({
      number: 49,
      branch: 'MajestyChibuikem/commit-summaries',
      title: 'feat: commit summaries every two hours',
    });
  });

  it('works without a parent count (commits saved before it was recorded)', () => {
    expect(parseMergedPullRequest(merge)?.number).toBe(49);
  });

  it('falls back to "Pull request #N" when the merge has no title line', () => {
    expect(parseMergedPullRequest('Merge pull request #7 from ada/x', 2)?.title).toBe('Pull request #7');
  });

  it('ignores ordinary commits, including ones that only mention a PR', () => {
    expect(parseMergedPullRequest('feat: add login (#12)', 1)).toBeNull();
    expect(parseMergedPullRequest("Merge branch 'main' into feature", 2)).toBeNull();
    expect(parseMergedPullRequest('fix: Merge pull request #3 handling', 1)).toBeNull();
  });

  it('trusts a single parent over the message (a squash or rebase that kept the text)', () => {
    expect(parseMergedPullRequest(merge, 1)).toBeNull();
  });
});

describe('splitCommitMessage', () => {
  it('separates the first line from the rest', () => {
    expect(splitCommitMessage('fix: crash\n\nIt crashed on empty input.\nNow it does not.')).toEqual({
      subject: 'fix: crash',
      body: 'It crashed on empty input.\nNow it does not.',
    });
    expect(splitCommitMessage('chore: tidy')).toEqual({ subject: 'chore: tidy', body: '' });
    expect(splitCommitMessage('')).toEqual({ subject: 'Update', body: '' });
  });
});
