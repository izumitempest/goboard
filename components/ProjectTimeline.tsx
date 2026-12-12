import React, { useState, useEffect, useMemo } from 'react';
import { ProjectUpdate, ProjectStatus, GitHubCommitItem, Comment } from '../types';
import { ItemDiscussion } from './ItemDiscussion';
import { buildThreads, targetKey, countComments } from '../utils/threads';
import { formatDate } from '../services/utils';
import { STATUS_CONFIG } from '../constants';
import { fetchRepoCommitsPage, peekSavedRepoCommits, parseGitHubRepoUrl } from '../services/githubService';
import { TIMELINE_COMMITS_PER_PAGE } from '../shared/githubApi';
import { parseMergedPullRequest, splitCommitMessage, type MergedPullRequest } from '../utils/mergeCommits';
import {
  Flag,
  GitMerge,
  Megaphone,
  ChevronDown,
  ChevronUp,
  X,
  GitCommit,
  ExternalLink,
  GitBranch,
  Layers,
  Sparkles,
  MessageCircle,
} from 'lucide-react';
import { useEscapeKey } from '../utils/useEscapeKey';

interface ProjectTimelineProps {
  updates: ProjectUpdate[];
  status: ProjectStatus;
  onAddUpdate?: (update: Omit<ProjectUpdate, 'id' | 'date'>) => void;
  repoUrl?: string;
  /** Project comments; with onAddComment, each update, commit and PR gets its own threads. */
  comments?: Comment[];
  onAddComment?: (comment: Comment) => void;
  onRequireAuth?: () => void;
  onProfileClick?: (uid: string) => void;
  /** Which commits are loaded, so the comments section can show discussions of the others. */
  onCommitsChange?: (state: { loaded: boolean; shas: string[] }) => void;
}

type TimelineFilter = 'all' | 'updates' | 'commits';

// Must match what api/render.ts preloads for the project page
const COMMITS_PER_PAGE = TIMELINE_COMMITS_PER_PAGE;

/** update: posted on GoBoard. commit: from GitHub. pr: a merge commit, shown as its PR. */
type EntryKind = 'update' | 'commit' | 'pr';

interface UnifiedTimelineEntry {
  id: string;
  kind: EntryKind;
  date: string;
  /** For updates: the update's own id (comments point at it). */
  updateId?: string;
  milestone?: string;
  /** An update's text, or a commit's first line, or a merged PR's title. */
  content: string;
  /** The rest of a commit message, if any. */
  body?: string;
  imageUrl?: string;
  sha?: string;
  shortSha?: string;
  /** Link to the commit, or to the PR for a merged PR. */
  url?: string;
  authorName?: string;
  authorAvatarUrl?: string;
  pr?: MergedPullRequest;
}

const BADGE = 'inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md border';
const CHIP_LINK =
  'inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-neutral-600 dark:text-neutral-400 bg-neutral-100 dark:bg-neutral-800/80 hover:bg-neutral-200 dark:hover:bg-neutral-750 border border-neutral-200/60 dark:border-neutral-700/60 px-1.5 py-0.5 rounded transition-colors';

export const ProjectTimeline: React.FC<ProjectTimelineProps> = ({
  updates = [],
  status,
  onAddUpdate,
  repoUrl,
  comments = [],
  onAddComment,
  onRequireAuth,
  onProfileClick,
  onCommitsChange,
}) => {
  // Which entry's discussion is open
  const [openDiscussion, setOpenDiscussion] = useState<string | null>(null);
  const threadsByTarget = useMemo(() => buildThreads(comments), [comments]);
  const threadsFor = (entry: UnifiedTimelineEntry) =>
    threadsByTarget.get(
      entry.kind === 'update'
        ? targetKey({ kind: 'update', updateId: entry.updateId! })
        : targetKey({ kind: 'commit', sha: entry.sha! })
    ) || [];
  const [expandedImage, setExpandedImage] = useState<string | null>(null);
  useEscapeKey(() => setExpandedImage(null), expandedImage !== null);
  const [showAll, setShowAll] = useState(false);
  const [gitCommits, setGitCommits] = useState<GitHubCommitItem[]>(
    () => (repoUrl ? peekSavedRepoCommits(repoUrl, COMMITS_PER_PAGE)?.commits : undefined) || []
  );
  const [loadingCommits, setLoadingCommits] = useState<boolean>(false);
  const [commitPage, setCommitPage] = useState(1);
  const [hasMoreCommits, setHasMoreCommits] = useState(false);
  const [loadingMoreCommits, setLoadingMoreCommits] = useState(false);
  const [filter, setFilter] = useState<TimelineFilter>('all');

  // Fetch git commits if repoUrl is present
  useEffect(() => {
    let isMounted = true;
    setCommitPage(1);
    if (!repoUrl) {
      setGitCommits([]);
      setHasMoreCommits(false);
      return;
    }

    // Show commits saved from an earlier visit at once, then refresh from GitHub
    const saved = peekSavedRepoCommits(repoUrl, COMMITS_PER_PAGE);
    setGitCommits(saved?.commits || []);
    setHasMoreCommits(!!saved?.hasMore);

    setLoadingCommits(true);
    fetchRepoCommitsPage(repoUrl, 1, COMMITS_PER_PAGE)
      .then(({ commits, hasMore }) => {
        // An empty answer can mean GitHub refused (rate limit): keep what's shown
        if (isMounted && (commits.length > 0 || !saved)) {
          setGitCommits(commits);
          setHasMoreCommits(hasMore);
        }
      })
      .catch((err) => {
        console.warn('Failed to load repo commits for timeline:', err);
      })
      .finally(() => {
        if (isMounted) {
          setLoadingCommits(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [repoUrl]);

  useEffect(() => {
    onCommitsChange?.({ loaded: !loadingCommits, shas: gitCommits.map((c) => c.sha) });
  }, [gitCommits, loadingCommits, onCommitsChange]);

  const loadOlderCommits = async () => {
    if (!repoUrl || loadingMoreCommits) return;
    setLoadingMoreCommits(true);
    try {
      const next = commitPage + 1;
      const { commits, hasMore } = await fetchRepoCommitsPage(repoUrl, next, COMMITS_PER_PAGE);
      setGitCommits((prev) => {
        const seen = new Set(prev.map((c) => c.sha));
        return [...prev, ...commits.filter((c) => !seen.has(c.sha))];
      });
      setCommitPage(next);
      setHasMoreCommits(hasMore && commits.length > 0);
      setShowAll(true);
    } finally {
      setLoadingMoreCommits(false);
    }
  };

  // Transform manual updates to unified entries
  const manualEntries: UnifiedTimelineEntry[] = updates.map((u) => ({
    id: `manual-${u.id}`,
    kind: 'update',
    updateId: u.id,
    date: u.date,
    milestone: u.milestone,
    content: u.content,
    imageUrl: u.imageUrl,
  }));

  // Git commits; a "Merge pull request" commit becomes one entry for its PR
  const repo = repoUrl ? parseGitHubRepoUrl(repoUrl) : null;
  const commitEntries: UnifiedTimelineEntry[] = gitCommits.map((c) => {
    const pr = parseMergedPullRequest(c.message, c.parentCount);
    const shared = {
      date: c.date,
      sha: c.sha,
      shortSha: c.shortSha,
      authorName: c.authorName,
      authorAvatarUrl: c.authorAvatarUrl,
    };
    if (pr) {
      return {
        ...shared,
        id: `pr-${c.sha}`,
        kind: 'pr' as const,
        content: pr.title,
        pr,
        url: repo ? `https://github.com/${repo.owner}/${repo.repo}/pull/${pr.number}` : c.htmlUrl,
      };
    }
    const { subject, body } = splitCommitMessage(c.message);
    return { ...shared, id: `commit-${c.sha}`, kind: 'commit' as const, content: subject, body: body || undefined, url: c.htmlUrl };
  });

  // Combine and sort
  const combinedEntries = [...manualEntries, ...commitEntries].sort(
    (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
  );

  // Filter based on selected tab
  const filteredEntries =
    filter === 'updates'
      ? manualEntries.sort(
          (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
        )
      : filter === 'commits'
      ? commitEntries.sort(
          (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
        )
      : combinedEntries;

  const statusConf = STATUS_CONFIG[status] || STATUS_CONFIG['idea'];
  const INITIAL_DISPLAY_COUNT = 5;
  const displayedEntries = showAll
    ? filteredEntries
    : filteredEntries.slice(0, INITIAL_DISPLAY_COUNT);
  const hasMore = filteredEntries.length > INITIAL_DISPLAY_COUNT;

  const hasCommits = gitCommits.length > 0;
  const hasManual = updates.length > 0;

  return (
    <div className="mb-10">
      {/* Section Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-6">
        <div className="flex items-center gap-2.5">
          <h3 className="text-[13px] font-bold text-neutral-400 uppercase tracking-wider">
            Build Journey
          </h3>
          {hasCommits && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-violet-50 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300 border border-violet-200/60 dark:border-violet-800/60">
              <GitCommit className="w-3 h-3 text-violet-500" />
              Live Git Commits
            </span>
          )}
          {loadingCommits && (
            <span className="text-[11px] text-neutral-400 dark:text-neutral-500 animate-pulse">
              Syncing git history...
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border ${statusConf.color}`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${statusConf.dot}`} />
            {statusConf.label}
          </span>
        </div>
      </div>

      {/* Progress Bar */}
      <div className="flex gap-1 mb-6">
        {(['idea', 'in-progress', 'beta', 'launched'] as ProjectStatus[]).map(
          (s, idx) => {
            const stages: ProjectStatus[] = ['idea', 'in-progress', 'beta', 'launched'];
            const currentIdx = stages.indexOf(status);
            const isActive = idx <= currentIdx;
            return (
              <div key={s} className="flex-1 flex flex-col items-center gap-1.5">
                <div
                  className={`h-1.5 w-full rounded-full transition ${
                    isActive
                      ? STATUS_CONFIG[s].dot
                      : 'bg-neutral-100 dark:bg-neutral-800'
                  }`}
                />
                <span
                  className={`text-[10px] font-medium ${
                    isActive
                      ? 'text-neutral-600 dark:text-neutral-300'
                      : 'text-neutral-300 dark:text-neutral-600'
                  }`}
                >
                  {STATUS_CONFIG[s].label}
                </span>
              </div>
            );
          }
        )}
      </div>

      {/* Activity Filter Tabs (if both manual updates and commits exist) */}
      {(hasCommits || hasManual) && (
        <div className="flex items-center justify-between flex-wrap gap-2 mb-6">
          {/* max-w-full + scroll so these never push the page wider than a phone screen */}
          <div className="inline-flex max-w-full overflow-x-auto items-center bg-neutral-100 dark:bg-neutral-900 p-0.5 rounded-xl border border-neutral-200/60 dark:border-neutral-800 text-xs">
            <button
              type="button"
              onClick={() => {
                setFilter('all');
                setShowAll(false);
              }}
              className={`px-2.5 sm:px-3 py-1.5 rounded-lg font-medium transition cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                filter === 'all'
                  ? 'bg-white dark:bg-neutral-800 text-neutral-900 dark:text-white shadow-2xs font-semibold'
                  : 'text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span className="sm:hidden">All</span>
              <span className="hidden sm:inline">All Activity</span>
              <span className="text-[10px] opacity-75">
                ({combinedEntries.length})
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setFilter('updates');
                setShowAll(false);
              }}
              className={`px-2.5 sm:px-3 py-1.5 rounded-lg font-medium transition cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                filter === 'updates'
                  ? 'bg-white dark:bg-neutral-800 text-neutral-900 dark:text-white shadow-2xs font-semibold'
                  : 'text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200'
              }`}
            >
              <Megaphone className="w-3.5 h-3.5 text-sky-500" />
              <span>Updates</span>
              <span className="text-[10px] opacity-75">({updates.length})</span>
            </button>

            {hasCommits && (
              <button
                type="button"
                onClick={() => {
                  setFilter('commits');
                  setShowAll(false);
                }}
                className={`px-2.5 sm:px-3 py-1.5 rounded-lg font-medium transition cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                  filter === 'commits'
                    ? 'bg-white dark:bg-neutral-800 text-neutral-900 dark:text-white shadow-2xs font-semibold'
                    : 'text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200'
                }`}
              >
                <GitCommit className="w-3.5 h-3.5 text-violet-500" />
                <span className="sm:hidden">Commits</span>
                <span className="hidden sm:inline">Git Commits</span>
                <span className="text-[10px] opacity-75">
                  ({gitCommits.length})
                </span>
              </button>
            )}
          </div>

          {repoUrl && hasCommits && (
            <a
              href={repoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[11px] text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-200 transition-colors"
            >
              <GitBranch className="w-3 h-3" />
              <span>View repo history</span>
              <ExternalLink className="w-3 h-3 opacity-60" />
            </a>
          )}
        </div>
      )}

      {/* Timeline List */}
      {filteredEntries.length > 0 ? (
        <div className="relative">
          {/* Vertical Connecting Line */}
          <div className="absolute left-[15px] top-2 bottom-2 w-px bg-neutral-200 dark:bg-neutral-800" />

          <div className="space-y-0">
            {displayedEntries.map((entry) => {
              const isGit = entry.kind !== 'update';
              const canDiscuss = !!onAddComment && (isGit ? !!entry.sha : !!entry.updateId);
              const threads = canDiscuss ? threadsFor(entry) : [];
              const commentCount = countComments(threads);
              const commentsOpen = canDiscuss && openDiscussion === entry.id;
              const accent =
                entry.kind === 'commit'
                  ? 'text-violet-700 dark:text-violet-300'
                  : entry.kind === 'pr'
                  ? 'text-emerald-700 dark:text-emerald-300'
                  : 'text-sky-700 dark:text-sky-300';
              return (
                <div key={entry.id} className="relative flex gap-4 pb-7 last:pb-0">
                  {/* Node Icon */}
                  <div className="relative z-10 shrink-0">
                    {entry.kind === 'commit' ? (
                      <div className="w-8 h-8 rounded-full bg-violet-100 dark:bg-violet-950/60 border border-violet-200 dark:border-violet-800/60 flex items-center justify-center text-violet-600 dark:text-violet-400 shadow-2xs">
                        <GitCommit className="w-4 h-4" />
                      </div>
                    ) : entry.kind === 'pr' ? (
                      <div className="w-8 h-8 rounded-full bg-emerald-100 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/60 flex items-center justify-center text-emerald-700 dark:text-emerald-400 shadow-2xs">
                        <GitMerge className="w-4 h-4" />
                      </div>
                    ) : entry.milestone ? (
                      <div className="w-8 h-8 rounded-full bg-sky-600 dark:bg-sky-700 border border-sky-700 dark:border-sky-600 flex items-center justify-center text-white shadow-2xs">
                        <Flag className="w-3.5 h-3.5" />
                      </div>
                    ) : (
                      <div className="w-8 h-8 rounded-full bg-sky-100 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800/60 flex items-center justify-center text-sky-600 dark:text-sky-400 shadow-2xs">
                        <Megaphone className="w-3.5 h-3.5" />
                      </div>
                    )}
                  </div>

                  {/* Entry Content: updates are posts (a card); commits and PRs are log lines */}
                  <div
                    className={`flex-grow min-w-0 ${
                      isGit
                        ? 'pt-0.5'
                        : 'rounded-2xl border border-sky-200/70 dark:border-sky-900/60 bg-sky-50/50 dark:bg-sky-950/20 px-4 py-3'
                    }`}
                  >
                    {/* Badges / Header line */}
                    <div className="flex flex-wrap items-center gap-2 mb-1.5">
                      {entry.kind === 'update' && (
                        <>
                          <span className={`${BADGE} text-sky-700 dark:text-sky-300 bg-white/80 dark:bg-sky-950/50 border-sky-200/80 dark:border-sky-800/60`}>
                            {entry.milestone ? 'Milestone' : 'Update'}
                          </span>
                          {entry.milestone && (
                            <span className="text-[13px] font-bold text-neutral-900 dark:text-neutral-100">{entry.milestone}</span>
                          )}
                        </>
                      )}
                      {entry.kind === 'commit' && (
                        <span className={`${BADGE} text-violet-700 dark:text-violet-300 bg-violet-50 dark:bg-violet-950/50 border-violet-200/60 dark:border-violet-800/60`}>
                          Git Commit
                        </span>
                      )}
                      {entry.kind === 'pr' && (
                        <span className={`${BADGE} text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200/60 dark:border-emerald-800/60`}>
                          Merged PR
                        </span>
                      )}
                      {isGit && entry.url && (
                        <a
                          href={entry.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={CHIP_LINK}
                          title={entry.kind === 'pr' ? 'View pull request on GitHub' : 'View commit on GitHub'}
                        >
                          <span>{entry.kind === 'pr' ? `#${entry.pr!.number}` : `#${entry.shortSha}`}</span>
                          <ExternalLink className="w-2.5 h-2.5 opacity-60" />
                        </a>
                      )}
                      {isGit && entry.authorName && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-neutral-500 dark:text-neutral-400">
                          {entry.authorAvatarUrl ? (
                            <img src={entry.authorAvatarUrl} alt="" className="w-4 h-4 rounded-full object-cover" />
                          ) : null}
                          <span>{entry.authorName}</span>
                        </span>
                      )}
                    </div>

                    {/* Body text */}
                    <p
                      className={`text-[13.5px] leading-relaxed whitespace-pre-line ${
                        isGit
                          ? 'text-neutral-800 dark:text-neutral-200 font-medium mb-1'
                          : 'text-neutral-700 dark:text-neutral-300 mb-2'
                      }`}
                    >
                      {entry.content}
                    </p>
                    {entry.kind === 'pr' && (
                      <p className="font-mono text-[11px] text-neutral-500 dark:text-neutral-400 mb-2 truncate">
                        from {entry.pr!.branch}
                      </p>
                    )}
                    {entry.body && (
                      <p className="text-[12.5px] text-neutral-500 dark:text-neutral-400 leading-relaxed whitespace-pre-line line-clamp-3 mb-2">
                        {entry.body}
                      </p>
                    )}

                    {/* Optional Image Attachment (updates) */}
                    {entry.imageUrl && (
                      <button
                        type="button"
                        onClick={() => setExpandedImage(expandedImage === entry.imageUrl ? null : entry.imageUrl!)}
                        className="mb-2 rounded-xl overflow-hidden border border-neutral-200 dark:border-neutral-800 hover:border-neutral-300 dark:hover:border-neutral-700 transition-colors inline-block cursor-pointer"
                      >
                        <img src={entry.imageUrl} alt="Update attachment" className="h-32 w-auto object-cover" />
                      </button>
                    )}

                    {/* Timestamp, and the entry's discussion toggle */}
                    <div className="flex items-center gap-3 text-[11px] text-neutral-500 dark:text-neutral-400">
                      <span>{formatDate(entry.date)}</span>
                      {canDiscuss && (
                        <button
                          type="button"
                          onClick={() => setOpenDiscussion(commentsOpen ? null : entry.id)}
                          aria-expanded={commentsOpen}
                          className={`inline-flex items-center gap-1 font-medium transition-colors cursor-pointer ${
                            commentsOpen || commentCount > 0 ? accent : 'hover:text-neutral-800 dark:hover:text-neutral-200'
                          }`}
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          {commentCount > 0 ? `${commentCount} comment${commentCount !== 1 ? 's' : ''}` : 'Comment'}
                        </button>
                      )}
                    </div>

                    {commentsOpen && (
                      <ItemDiscussion
                        target={
                          isGit
                            ? {
                                kind: 'commit',
                                commit: {
                                  sha: entry.sha!,
                                  shortSha: entry.shortSha || entry.sha!.slice(0, 7),
                                  message: (entry.kind === 'pr' ? `PR #${entry.pr!.number}: ${entry.content}` : entry.content).slice(0, 140),
                                },
                                label: entry.kind === 'pr' ? `PR #${entry.pr!.number}` : `commit ${entry.shortSha}`,
                              }
                            : { kind: 'update', updateId: entry.updateId!, label: entry.milestone ? `the milestone ${entry.milestone}` : 'this update' }
                        }
                        threads={threads}
                        onAddComment={onAddComment!}
                        onRequireAuth={onRequireAuth || (() => {})}
                        onProfileClick={onProfileClick}
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Show More / Show Less */}
          {(!hasMore || showAll) && hasMoreCommits && filter !== 'updates' && (
            <button
              type="button"
              onClick={loadOlderCommits}
              disabled={loadingMoreCommits}
              className="flex items-center gap-1.5 ml-12 mt-4 text-[12px] font-semibold text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200 transition-colors cursor-pointer disabled:opacity-60"
            >
              <ChevronDown className="w-3.5 h-3.5" />
              {loadingMoreCommits ? 'Loading older commits...' : `Load older commits (${gitCommits.length} loaded)`}
            </button>
          )}
          {hasMore && (
            <button
              type="button"
              onClick={() => setShowAll(!showAll)}
              className="flex items-center gap-1.5 ml-12 mt-4 text-[12px] font-semibold text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200 transition-colors cursor-pointer"
            >
              {showAll ? (
                <>
                  <ChevronUp className="w-3.5 h-3.5" /> Show fewer
                </>
              ) : (
                <>
                  <ChevronDown className="w-3.5 h-3.5" /> Show {filteredEntries.length - INITIAL_DISPLAY_COUNT} older{' '}
                  {filter === 'updates' ? 'update' : filter === 'commits' ? 'commit' : 'entr'}
                  {filteredEntries.length - INITIAL_DISPLAY_COUNT !== 1 ? (filter === 'all' ? 'ies' : 's') : filter === 'all' ? 'y' : ''}
                </>
              )}
            </button>
          )}
        </div>
      ) : (
        <div className="text-center py-8 px-4 rounded-2xl border border-dashed border-neutral-200 dark:border-neutral-800">
          <p className="text-[13px] text-neutral-500 dark:text-neutral-400 font-medium mb-1">
            {filter === 'updates'
              ? 'No updates posted yet.'
              : filter === 'commits'
              ? 'No recent git commits found for this repository.'
              : 'No build updates or commits recorded yet.'}
          </p>
          <p className="text-[11px] text-neutral-400 dark:text-neutral-500">
            {repoUrl
              ? 'Pushes made to the connected GitHub repository automatically appear here.'
              : 'The author can post milestones or connect a GitHub repository to track progress.'}
          </p>
        </div>
      )}

      {/* Lightbox for expanded image */}
      {expandedImage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70"
          onClick={() => setExpandedImage(null)}
        >
          <button aria-label="Close"
            type="button"
            onClick={() => setExpandedImage(null)}
            className="absolute top-4 right-4 w-10 h-10 bg-white/10 hover:bg-white/20 rounded-full flex items-center justify-center text-white transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
          <img
            src={expandedImage}
            alt="Expanded update preview"
            className="max-w-full max-h-[85vh] rounded-xl object-contain shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </div>
  );
};
