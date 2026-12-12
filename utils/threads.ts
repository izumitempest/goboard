import type { Comment } from '../types';

// Comments are stored flat on the project, each reply pointing at the comment it
// answers. They're shown as one-level threads, like Slack: a comment, then every reply
// under it (replies to replies included) in date order.

/** Where a thread lives: the project itself, one update, or one commit (or merged PR). */
export type ThreadTarget = { kind: 'general' } | { kind: 'update'; updateId: string } | { kind: 'commit'; sha: string };

export interface Thread {
  root: Comment;
  /** Every reply in the thread, oldest first. */
  replies: Comment[];
}

const time = (c: Comment) => Date.parse(c.date) || 0;
const byDate = (a: Comment, b: Comment) => time(a) - time(b);

export function targetOf(comment: Comment): ThreadTarget {
  if (comment.parentCommit?.sha) return { kind: 'commit', sha: comment.parentCommit.sha };
  if (comment.parentUpdateId) return { kind: 'update', updateId: comment.parentUpdateId };
  return { kind: 'general' };
}

export function targetKey(target: ThreadTarget): string {
  return target.kind === 'general' ? 'general' : target.kind === 'update' ? `update:${target.updateId}` : `commit:${target.sha}`;
}

/**
 * The comment a thread starts from. A reply whose parent is gone starts its own thread,
 * and so does a comment caught in a reply loop (bad data), so nothing shows twice.
 */
export function threadRoot(comment: Comment, byId: Map<string, Comment>): Comment {
  let current = comment;
  const seen = new Set<string>([current.id]);
  while (current.parentCommentId) {
    const parent = byId.get(current.parentCommentId);
    if (!parent) break;
    if (seen.has(parent.id)) return comment;
    seen.add(parent.id);
    current = parent;
  }
  return current;
}

/** Every thread on the project, grouped by targetKey of where its first comment was posted. */
export function buildThreads(comments: Comment[]): Map<string, Thread[]> {
  const byId = new Map(comments.map((c) => [c.id, c]));
  const threads = new Map<string, Thread>();
  for (const comment of [...comments].sort(byDate)) {
    const root = threadRoot(comment, byId);
    let thread = threads.get(root.id);
    if (!thread) {
      thread = { root, replies: [] };
      threads.set(root.id, thread);
    }
    if (comment !== root) thread.replies.push(comment);
  }
  const grouped = new Map<string, Thread[]>();
  for (const thread of threads.values()) {
    const key = targetKey(targetOf(thread.root));
    grouped.set(key, [...(grouped.get(key) || []), thread]);
  }
  return grouped;
}

/** Comment count for a target, replies included. */
export function countComments(threads: Thread[] | undefined): number {
  return (threads || []).reduce((n, t) => n + 1 + t.replies.length, 0);
}
