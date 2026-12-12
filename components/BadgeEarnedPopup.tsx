import React, { useEffect, useState } from 'react';
import { m as motion, AnimatePresence } from 'framer-motion';
import { X } from 'lucide-react';
import { BADGES, type AwardedBadge } from '../shared/badges';
import { BadgeIcon } from './BadgeIcon';
import { findUnseenBadges, loadSeenBadges, saveSeenBadges } from '../services/badgeSeen';
import { useEscapeKey } from '../utils/useEscapeKey';

interface Props {
  uid: string | null | undefined;
  badges: AwardedBadge[] | undefined;
  onViewProfile: () => void;
}

/**
 * Celebrates newly earned badges, one at a time. Works off the live profile, so a
 * badge awarded while the student was away (e.g. their project was approved) pops up
 * the next time they open GoBoard.
 */
export const BadgeEarnedPopup: React.FC<Props> = ({ uid, badges, onViewProfile }) => {
  const [queue, setQueue] = useState<AwardedBadge[]>([]);

  useEffect(() => {
    if (!uid) {
      setQueue([]);
      return;
    }
    const seen = loadSeenBadges(uid);
    const unseen = findUnseenBadges(badges, seen).filter((b) => b.id in BADGES);
    if (seen === null) {
      // First visit on this device: remember older badges so they don't pop up.
      const unseenIds = new Set(unseen.map((b) => b.id));
      saveSeenBadges(uid, (badges || []).map((b) => b.id).filter((id) => !unseenIds.has(id)));
    }
    setQueue((q) => [...q, ...unseen.filter((b) => !q.some((x) => x.id === b.id))]);
  }, [uid, badges]);

  const current = queue[0];

  const dismiss = (thenViewProfile = false) => {
    if (!uid || !current) return;
    const seen = loadSeenBadges(uid) ?? new Set<string>();
    seen.add(current.id);
    saveSeenBadges(uid, seen);
    setQueue((q) => q.slice(1));
    if (thenViewProfile) onViewProfile();
  };

  useEscapeKey(() => dismiss(), !!current);

  const def = current ? BADGES[current.id] : null;

  return (
    <AnimatePresence>
      {current && def && (
        <motion.div
          key="badge-backdrop"
          className="fixed inset-0 z-[90] flex items-center justify-center p-4 bg-black/50"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          onClick={() => dismiss()}
        >
          <motion.div
            key={current.id}
            role="dialog"
            aria-modal="true"
            aria-labelledby="badge-earned-title"
            className="relative w-full max-w-sm rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-2xl p-6 text-center"
            initial={{ opacity: 0, scale: 0.92, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96 }}
            transition={{ duration: 0.22, ease: 'easeOut' }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => dismiss()}
              aria-label="Close"
              className="absolute top-3 right-3 p-1.5 rounded-lg text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800"
            >
              <X className="w-4 h-4" />
            </button>

            <p className="text-[11px] font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
              Badge earned
            </p>
            <motion.div
              className="flex justify-center my-5"
              initial={{ rotate: -12, scale: 0.6 }}
              animate={{ rotate: 0, scale: 1 }}
              transition={{ type: 'spring', stiffness: 260, damping: 16, delay: 0.08 }}
            >
              <BadgeIcon id={current.id} size="lg" />
            </motion.div>
            <h2 id="badge-earned-title" className="text-xl font-bold text-neutral-900 dark:text-white">
              {def.name}
            </h2>
            <p className="mt-1.5 text-sm text-neutral-600 dark:text-neutral-400">{def.description}</p>
            {current.note && <p className="mt-1 text-xs text-neutral-500">{current.note}</p>}

            <div className="mt-6 flex gap-2">
              <button
                type="button"
                onClick={() => dismiss()}
                className="flex-1 px-4 py-2.5 rounded-xl text-sm font-medium border border-neutral-200 dark:border-neutral-700 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800"
              >
                {queue.length > 1 ? `Next (${queue.length - 1} more)` : 'Nice!'}
              </button>
              <button
                type="button"
                onClick={() => dismiss(true)}
                className="flex-1 px-4 py-2.5 rounded-xl text-sm font-semibold bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 hover:opacity-90"
              >
                See my badges
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
