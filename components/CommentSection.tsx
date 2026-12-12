import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Comment, ProjectUpdate } from '../types';
import { useAuth } from '../contexts/AuthContext';
import { Button } from './Button';
import { MessageSquare, Send, Lock, GitCommit, Megaphone } from 'lucide-react';
import { MentionTextarea } from './MentionTextarea';
import { ThreadList } from './CommentThreads';
import { Mention, splitMentions, keepMentionsInText } from '../utils/mentions';
import { buildThreads, countComments, type Thread } from '../utils/threads';

/** Comment text with @-tags as links to the tagged person's profile. */
export const CommentText: React.FC<{ comment: Comment; onProfileClick?: (uid: string) => void; className?: string }> = ({
  comment,
  onProfileClick,
  className,
}) => (
  <p className={className}>
    {splitMentions(comment.content, comment.mentions).map((part, i) =>
      'mention' in part ? (
        <button
          key={i}
          type="button"
          onClick={() => onProfileClick?.(part.mention.uid)}
          className="font-semibold text-gouni-primary dark:text-blue-400 hover:underline cursor-pointer"
        >
          {part.text}
        </button>
      ) : (
        <React.Fragment key={i}>{part.text}</React.Fragment>
      )
    )}
  </p>
);

interface CommentSectionProps {
  comments: Comment[];
  onAddComment: (comment: Comment) => void;
  onRequireAuth: () => void;
  onProfileClick?: (userId: string) => void;
  /** The project's updates, to label discussions of updates that aren't shown elsewhere. */
  updates?: ProjectUpdate[];
  /**
   * True when a thread group (by targetKey) is shown in the Build Journey, so it's left
   * out here. Without it, every thread is shown here (e.g. on writings).
   */
  shownInTimeline?: (targetKey: string) => boolean;
}

export const CommentSection: React.FC<CommentSectionProps> = ({
  comments,
  onAddComment,
  onRequireAuth,
  onProfileClick,
  updates = [],
  shownInTimeline,
}) => {
  const { user, profile } = useAuth();
  const [newComment, setNewComment] = useState('');
  const [mentions, setMentions] = useState<Mention[]>([]);

  // Lazy render observer to delay mounting until scrolled into view
  const [isVisible, setIsVisible] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isVisible) return;
    if (typeof window === 'undefined' || !('IntersectionObserver' in window)) {
      setIsVisible(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setIsVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '300px' }
    );

    if (containerRef.current) {
      observer.observe(containerRef.current);
    }

    return () => observer.disconnect();
  }, [isVisible]);

  const displayName = profile?.displayName || user?.email?.split('@')[0] || 'Student';

  const grouped = useMemo(() => buildThreads(comments), [comments]);
  const generalThreads = grouped.get('general') || [];
  // Discussions of updates and commits that the Build Journey isn't showing
  const elsewhere: { key: string; threads: Thread[] }[] = [];
  let inTimeline = 0;
  grouped.forEach((threads, key) => {
    if (key === 'general') return;
    if (shownInTimeline?.(key)) inTimeline += countComments(threads);
    else elsewhere.push({ key, threads });
  });

  const post = (content: string, tagged: Mention[], root?: Comment) => {
    if (!user) {
      onRequireAuth();
      return;
    }
    onAddComment({
      id: Date.now().toString(),
      author: displayName,
      content,
      date: new Date().toISOString(),
      authorUid: user.uid,
      authorPhotoURL: profile?.photoURL || null,
      // A reply belongs to the same place as the thread it's in
      parentUpdateId: root?.parentUpdateId || null,
      parentCommentId: root?.id || null,
      ...(root?.parentCommit && { parentCommit: root.parentCommit }),
      ...(tagged.length && { mentions: tagged }),
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const content = newComment.trim();
    if (!content) return;
    post(content, keepMentionsInText(content, mentions));
    setNewComment('');
    setMentions([]);
  };

  const threadProps = {
    onReply: (root: Comment, content: string, tagged: Mention[]) => post(content, tagged, root),
    signedIn: !!user,
    onRequireAuth,
    myUid: user?.uid,
    onProfileClick,
    replyingAs: user ? displayName : undefined,
  };

  const heading = (
    <h3 className="text-lg font-bold text-neutral-900 dark:text-white flex flex-wrap items-baseline gap-x-2">
      <span className="flex items-center gap-2">
        <MessageSquare className="w-5 h-5 text-neutral-400 dark:text-neutral-500 self-center" />
        {comments.length} Comment{comments.length !== 1 ? 's' : ''}
      </span>
      {inTimeline > 0 && (
        <span className="text-[12px] font-medium text-neutral-400 dark:text-neutral-500">
          {inTimeline} in the Build Journey above
        </span>
      )}
    </h3>
  );

  // Deferred placeholder before user scrolls to comments
  if (!isVisible) {
    return (
      <div ref={containerRef} className="mt-10 pt-10 border-t border-neutral-200 dark:border-neutral-800">
        <div className="flex items-center justify-between py-4">
          {heading}
          <button
            type="button"
            onClick={() => setIsVisible(true)}
            className="text-xs font-medium text-neutral-500 hover:text-neutral-900 dark:hover:text-white transition-colors cursor-pointer"
          >
            Load discussion
          </button>
        </div>
        <div className="h-20 bg-neutral-50 dark:bg-neutral-800/40 rounded-2xl animate-pulse" />
      </div>
    );
  }

  return (
    <div ref={containerRef} className="mt-10 pt-10 border-t border-neutral-200 dark:border-neutral-800">
      <div className="mb-4">{heading}</div>

      <div className="mb-8">
        {generalThreads.length > 0 ? (
          <ThreadList threads={generalThreads} {...threadProps} />
        ) : (
          elsewhere.length === 0 && (
            <p className="text-sm text-neutral-400 dark:text-neutral-500 py-6 text-center">
              No comments yet. Be the first to share your thoughts.
            </p>
          )
        )}

        {elsewhere.map(({ key, threads }) => {
          const root = threads[0].root;
          const update = root.parentUpdateId ? updates.find((u) => u.id === root.parentUpdateId) : undefined;
          return (
            <div
              key={key}
              className={`mt-6 px-4 rounded-xl border ${
                root.parentCommit
                  ? 'bg-violet-50/40 dark:bg-violet-950/20 border-violet-100 dark:border-violet-900/40'
                  : 'bg-sky-50/40 dark:bg-sky-950/20 border-sky-100 dark:border-sky-900/40'
              }`}
            >
              <div className="pt-3.5">
                {root.parentCommit ? (
                  <p className="flex items-center gap-1.5 text-[12px] font-semibold text-violet-700 dark:text-violet-300 uppercase tracking-wider">
                    <GitCommit className="w-3.5 h-3.5" /> On commit <span className="font-mono normal-case">#{root.parentCommit.shortSha}</span>
                  </p>
                ) : (
                  <p className="flex items-center gap-1.5 text-[12px] font-semibold text-sky-700 dark:text-sky-300 uppercase tracking-wider">
                    <Megaphone className="w-3.5 h-3.5" /> {update ? `On ${update.milestone || 'an update'}` : 'On a removed update'}
                  </p>
                )}
                <p className="mt-0.5 text-[13px] text-neutral-600 dark:text-neutral-300 line-clamp-2">
                  {root.parentCommit?.message || update?.content || ''}
                </p>
              </div>
              <ThreadList threads={threads} {...threadProps} size="sm" />
            </div>
          );
        })}
      </div>

      {/* Comment form */}
      {user ? (
        <form onSubmit={handleSubmit} className="bg-white dark:bg-neutral-900 rounded-2xl border border-neutral-200 dark:border-neutral-800 p-5 shadow-sm">
          <div className="mb-4">
            <p className="mb-3 text-[13px] font-medium text-neutral-500 dark:text-neutral-400">
              Commenting as{' '}
              <span className="font-semibold text-neutral-800 dark:text-neutral-200">{displayName}</span>
            </p>

            <MentionTextarea
              value={newComment}
              onChange={setNewComment}
              mentions={mentions}
              onMentionsChange={setMentions}
              excludeUid={user.uid}
              aria-label="Your comment"
              className="w-full p-3.5 border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 rounded-xl focus:ring-2 focus:ring-gouni-primary/20 focus:border-gouni-primary/40 outline-none min-h-[100px] text-sm resize-none transition-colors text-neutral-900 dark:text-neutral-100 placeholder:text-neutral-400 dark:placeholder:text-neutral-500"
              placeholder="Share your thoughts on the code, design, or functionality... Type @ to tag someone."
              required
            />
          </div>
          <div className="flex justify-end">
            <Button type="submit" size="sm" className="rounded-xl">
              <Send className="w-3.5 h-3.5" />
              Post Comment
            </Button>
          </div>
        </form>
      ) : (
        <button
          onClick={onRequireAuth}
          className="w-full flex items-center justify-center gap-2 py-4 rounded-2xl border-2 border-dashed border-neutral-200 dark:border-neutral-800 text-[13px] font-medium text-neutral-400 dark:text-neutral-500 hover:text-neutral-600 dark:hover:text-neutral-300 hover:border-neutral-300 dark:hover:border-neutral-700 transition-colors cursor-pointer"
        >
          <Lock className="w-4 h-4" />
          Sign in to leave a comment
        </button>
      )}
    </div>
  );
};
