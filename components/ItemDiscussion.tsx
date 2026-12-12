import React, { useState } from 'react';
import { Send } from 'lucide-react';
import type { Comment, CommentCommitRef } from '../types';
import { useAuth } from '../contexts/AuthContext';
import { MentionTextarea } from './MentionTextarea';
import { ThreadList } from './CommentThreads';
import { Mention, keepMentionsInText } from '../utils/mentions';
import type { Thread } from '../utils/threads';

export type DiscussionTarget =
  | { kind: 'update'; updateId: string; label: string }
  | { kind: 'commit'; commit: CommentCommitRef; label: string };

interface ItemDiscussionProps {
  target: DiscussionTarget;
  /** This item's threads (from buildThreads). */
  threads: Thread[];
  onAddComment: (comment: Comment) => void;
  onRequireAuth: () => void;
  onProfileClick?: (uid: string) => void;
}

/** The threads under one update, commit or merged PR in the Build Journey. */
export const ItemDiscussion: React.FC<ItemDiscussionProps> = ({ target, threads, onAddComment, onRequireAuth, onProfileClick }) => {
  const { user, profile } = useAuth();
  const [text, setText] = useState('');
  const [mentions, setMentions] = useState<Mention[]>([]);

  const post = (content: string, tagged: Mention[], parentCommentId: string | null) => {
    if (!user) return onRequireAuth();
    onAddComment({
      id: Date.now().toString(),
      author: profile?.displayName || user.email?.split('@')[0] || 'Student',
      content,
      date: new Date().toISOString(),
      authorUid: user.uid,
      authorPhotoURL: profile?.photoURL || null,
      parentUpdateId: target.kind === 'update' ? target.updateId : null,
      parentCommentId,
      ...(target.kind === 'commit' && { parentCommit: target.commit }),
      ...(tagged.length && { mentions: tagged }),
    });
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const content = text.trim();
    if (!content) return;
    post(content, keepMentionsInText(content, mentions), null);
    setText('');
    setMentions([]);
  };

  return (
    <div className="mt-2 mb-1 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white/70 dark:bg-neutral-900/60 px-3.5">
      {threads.length > 0 && (
        <ThreadList
          threads={threads}
          onReply={(root, content, tagged) => post(content, tagged, root.id)}
          signedIn={!!user}
          onRequireAuth={onRequireAuth}
          myUid={user?.uid}
          onProfileClick={onProfileClick}
          size="sm"
        />
      )}

      {user ? (
        <form onSubmit={submit} className={`py-3 ${threads.length ? 'border-t border-neutral-100 dark:border-neutral-800' : ''}`}>
          <div className="flex items-end gap-2">
            <MentionTextarea
              value={text}
              onChange={setText}
              mentions={mentions}
              onMentionsChange={setMentions}
              excludeUid={user.uid}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit(e);
              }}
              rows={2}
              aria-label={`Comment on ${target.label}`}
              placeholder={threads.length ? 'Start a new thread…' : `Ask about this ${target.kind === 'update' ? 'update' : target.label.startsWith('PR') ? 'PR' : 'commit'} or give feedback… Type @ to tag someone.`}
              className="w-full block p-2.5 border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 rounded-lg text-[13px] resize-none outline-none focus:ring-2 focus:ring-gouni-primary/20 focus:border-gouni-primary/40 text-neutral-900 dark:text-neutral-100 placeholder:text-neutral-400 dark:placeholder:text-neutral-500"
            />
            <button
              type="submit"
              disabled={!text.trim()}
              aria-label="Post comment"
              className="shrink-0 p-2.5 rounded-lg bg-neutral-900 dark:bg-white text-white dark:text-neutral-950 hover:bg-neutral-800 dark:hover:bg-neutral-200 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </div>
        </form>
      ) : (
        <button
          type="button"
          onClick={onRequireAuth}
          className="w-full py-3 text-[12px] font-medium text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200 transition-colors cursor-pointer"
        >
          Sign in to join the discussion
        </button>
      )}
    </div>
  );
};
