import React, { useState } from 'react';
import { Reply, Send, ChevronDown, ChevronUp } from 'lucide-react';
import type { Comment } from '../types';
import { formatDate, isAnonymousName } from '../services/utils';
import { useResolvedUser } from '../contexts/UserCacheContext';
import { UserAvatar } from './UserAvatar';
import { CommentText } from './CommentSection';
import { MentionTextarea } from './MentionTextarea';
import { Mention, keepMentionsInText } from '../utils/mentions';
import type { Thread } from '../utils/threads';

/**
 * Posted anonymously, back when GoBoard offered that. Those commenters were promised
 * anonymity, so their comments keep showing only the generated name.
 */
export function isAnonymousComment(comment: Comment): boolean {
  return comment.isAnonymous === true || isAnonymousName(comment.author);
}

/**
 * One comment. Older anonymous comments show only their generated name: no real name,
 * photo or profile link.
 */
export const CommentRow: React.FC<{
  comment: Comment;
  onProfileClick?: (uid: string) => void;
  onReply?: () => void;
  size?: 'sm' | 'md';
}> = ({ comment, onProfileClick, onReply, size = 'md' }) => {
  const anonymous = isAnonymousComment(comment);
  const resolved = useResolvedUser(anonymous ? undefined : comment.authorUid, comment.author, anonymous ? null : comment.authorPhotoURL);
  const small = size === 'sm';

  return (
    <div className={`flex ${small ? 'gap-2.5 py-2.5' : 'gap-3 py-3.5'}`}>
      <UserAvatar
        uid={anonymous ? undefined : comment.authorUid}
        photoURL={resolved.photoURL}
        fallbackName={resolved.displayName}
        size={small ? 'sm' : 'md'}
      />
      <div className="flex-grow min-w-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 mb-0.5">
          {anonymous || !comment.authorUid ? (
            <span className="text-[13px] font-semibold text-neutral-900 dark:text-neutral-100">{resolved.displayName}</span>
          ) : (
            <button
              type="button"
              onClick={() => onProfileClick?.(comment.authorUid!)}
              className="text-[13px] font-semibold text-neutral-900 dark:text-neutral-100 hover:underline cursor-pointer"
            >
              {resolved.displayName}
            </button>
          )}
          <span className="text-[11px] text-neutral-400 dark:text-neutral-500">{formatDate(comment.date)}</span>
          {onReply && (
            <button
              type="button"
              onClick={onReply}
              className="text-[11px] text-neutral-500 dark:text-neutral-400 hover:text-gouni-primary dark:hover:text-blue-400 transition-colors inline-flex items-center gap-1 cursor-pointer"
            >
              <Reply className="w-3 h-3" /> Reply
            </button>
          )}
        </div>
        <CommentText
          comment={comment}
          onProfileClick={onProfileClick}
          className={`${small ? 'text-[13px]' : 'text-[14px]'} text-neutral-600 dark:text-neutral-300 leading-relaxed whitespace-pre-line break-words`}
        />
      </div>
    </div>
  );
};

interface ThreadListProps {
  threads: Thread[];
  /** Builds and posts the reply (the container knows who's posting, and as what). */
  onReply: (root: Comment, content: string, mentions: Mention[]) => void;
  signedIn: boolean;
  onRequireAuth: () => void;
  myUid?: string;
  onProfileClick?: (uid: string) => void;
  /** Shown above the reply box, e.g. "Replying as SwiftFalcon_42". */
  replyingAs?: string;
  size?: 'sm' | 'md';
}

/**
 * Threads, one level deep like Slack: each comment, then its replies under it, folded to
 * "3 replies" until opened. Replying to a reply stays in the same thread and tags that
 * person (unless it's an older anonymous comment).
 */
export const ThreadList: React.FC<ThreadListProps> = ({
  threads,
  onReply,
  signedIn,
  onRequireAuth,
  myUid,
  onProfileClick,
  replyingAs,
  size = 'md',
}) => {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [replyRoot, setReplyRoot] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [mentions, setMentions] = useState<Mention[]>([]);

  const setThreadOpen = (id: string, isOpen: boolean) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (isOpen) next.add(id);
      else next.delete(id);
      return next;
    });

  const startReply = (root: Comment, to: Comment) => {
    if (!signedIn) {
      onRequireAuth();
      return;
    }
    setThreadOpen(root.id, true);
    setReplyRoot(root.id);
    const tagged = to !== root && to.authorUid && to.authorUid !== myUid && !isAnonymousComment(to);
    if (tagged) {
      setText(`@${to.author} `);
      setMentions([{ uid: to.authorUid!, name: to.author }]);
    } else {
      setText('');
      setMentions([]);
    }
  };

  const cancelReply = () => {
    setReplyRoot(null);
    setText('');
    setMentions([]);
  };

  const submit = (root: Comment) => (e: React.FormEvent) => {
    e.preventDefault();
    const content = text.trim();
    if (!content) return;
    onReply(root, content, keepMentionsInText(content, mentions));
    cancelReply();
  };

  const small = size === 'sm';

  return (
    <div className="divide-y divide-neutral-100 dark:divide-neutral-800">
      {threads.map(({ root, replies }) => {
        const isOpen = open.has(root.id);
        const people = [...new Map(replies.map((r) => [isAnonymousComment(r) ? r.author : r.authorUid || r.author, r])).values()].slice(0, 3);
        return (
          <div key={root.id}>
            <CommentRow comment={root} onProfileClick={onProfileClick} onReply={() => startReply(root, root)} size={size} />

            {replies.length > 0 && (
              <div className={small ? 'ml-8 mb-2' : 'ml-12 mb-3'}>
                {isOpen ? (
                  <div className="border-l-2 border-neutral-200 dark:border-neutral-800 pl-3.5">
                    {replies.map((reply) => (
                      <CommentRow
                        key={reply.id}
                        comment={reply}
                        onProfileClick={onProfileClick}
                        onReply={() => startReply(root, reply)}
                        size="sm"
                      />
                    ))}
                  </div>
                ) : null}
                <button
                  type="button"
                  onClick={() => setThreadOpen(root.id, !isOpen)}
                  aria-expanded={isOpen}
                  className="mt-1 inline-flex items-center gap-2 text-[12px] font-semibold text-gouni-primary dark:text-blue-400 hover:underline cursor-pointer"
                >
                  {!isOpen && (
                    <span className="flex -space-x-1.5" aria-hidden="true">
                      {people.map((p) => {
                        const anonymous = isAnonymousComment(p);
                        return (
                          <UserAvatar
                            key={p.id}
                            uid={anonymous ? undefined : p.authorUid}
                            photoURL={anonymous ? null : p.authorPhotoURL}
                            fallbackName={p.author}
                            size="xs"
                            className="ring-2 ring-white dark:ring-neutral-950"
                          />
                        );
                      })}
                    </span>
                  )}
                  {isOpen ? (
                    <>
                      <ChevronUp className="w-3.5 h-3.5" /> Hide replies
                    </>
                  ) : (
                    <>
                      {replies.length} {replies.length === 1 ? 'reply' : 'replies'}
                      <span className="font-normal text-neutral-400 dark:text-neutral-500">
                        · last {formatDate(replies[replies.length - 1].date)}
                      </span>
                      <ChevronDown className="w-3.5 h-3.5" />
                    </>
                  )}
                </button>
              </div>
            )}

            {replyRoot === root.id && (
              <form onSubmit={submit(root)} className={`${small ? 'ml-8' : 'ml-12'} mb-3`}>
                {replyingAs && (
                  <p className="mb-1.5 text-[11px] text-neutral-500 dark:text-neutral-400">
                    Replying as <span className="font-semibold">{replyingAs}</span>
                  </p>
                )}
                <div className="flex items-end gap-2">
                  <MentionTextarea
                    value={text}
                    onChange={setText}
                    mentions={mentions}
                    onMentionsChange={setMentions}
                    excludeUid={myUid}
                    autoFocus
                    // Start after the "@Name " tag, not before it
                    onFocus={(e) => {
                      const end = e.currentTarget.value.length;
                      e.currentTarget.setSelectionRange(end, end);
                    }}
                    rows={2}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit(root)(e);
                      if (e.key === 'Escape') cancelReply();
                    }}
                    aria-label={`Reply to ${root.author || 'comment'}`}
                    placeholder="Reply in thread… Type @ to tag someone."
                    className="w-full block p-2.5 border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 rounded-lg text-[13px] resize-none outline-none focus:ring-2 focus:ring-gouni-primary/20 focus:border-gouni-primary/40 text-neutral-900 dark:text-neutral-100 placeholder:text-neutral-400 dark:placeholder:text-neutral-500"
                  />
                  <div className="flex flex-col gap-1.5 shrink-0">
                    <button
                      type="submit"
                      disabled={!text.trim()}
                      aria-label="Post reply"
                      className="p-2.5 rounded-lg bg-neutral-900 dark:bg-white text-white dark:text-neutral-950 hover:bg-neutral-800 dark:hover:bg-neutral-200 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                    >
                      <Send className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={cancelReply}
                  className="mt-1 text-[11px] text-neutral-500 dark:text-neutral-400 hover:underline cursor-pointer"
                >
                  Cancel
                </button>
              </form>
            )}
          </div>
        );
      })}
    </div>
  );
};
