import React from 'react';
import { useNavigate } from 'react-router-dom';
import { BookOpen, ArrowLeft, Feather } from 'lucide-react';
import { usePageTitle } from '../utils/usePageTitle';

// Placeholder content for the blurred preview behind the "Coming soon" card.
const PREVIEW = [
  { genre: 'Poem', title: 'Binary Sunset', lines: 3 },
  { genre: 'Short story', title: 'The Last Commit', lines: 4 },
  { genre: 'Essay', title: 'Why We Build', lines: 3 },
  { genre: 'Poem', title: 'Night Shift at the Lab', lines: 2 },
  { genre: 'Short story', title: 'Merge Conflict', lines: 4 },
  { genre: 'Essay', title: 'Notes from 100 Level', lines: 3 },
];

/** Shown at /lit-club and /writing/:id until Lit Club launches (see featureFlags.ts). */
const LitClubComingSoonPage: React.FC = () => {
  usePageTitle('Lit Club (coming soon)');
  const navigate = useNavigate();

  return (
    <div className="relative max-w-[1440px] mx-auto min-h-[70vh] overflow-hidden">
      {/* Blurred preview */}
      <div aria-hidden="true" className="pointer-events-none select-none blur-[6px] opacity-60 p-4 sm:p-6">
        <div className="h-7 w-40 rounded-lg bg-neutral-200 dark:bg-neutral-800 mb-2" />
        <div className="h-4 w-72 rounded bg-neutral-100 dark:bg-neutral-800/60 mb-8" />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {PREVIEW.map((item) => (
            <div
              key={item.title}
              className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-5"
            >
              <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-500">{item.genre}</span>
              <h3 className="mt-1 text-lg font-bold text-neutral-900 dark:text-white">{item.title}</h3>
              <div className="mt-3 space-y-2">
                {Array.from({ length: item.lines }).map((_, i) => (
                  <div key={i} className="h-3 rounded bg-neutral-100 dark:bg-neutral-800" style={{ width: `${92 - i * 14}%` }} />
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Coming soon card */}
      <div className="absolute inset-0 flex items-start justify-center p-4 pt-16 sm:pt-28">
        <div className="w-full max-w-md rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white/95 dark:bg-neutral-900/95 shadow-2xl p-7 text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400">
            <BookOpen className="h-6 w-6" />
          </div>
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">
            <Feather className="h-3 w-3" /> Coming soon
          </span>
          <h1 className="mt-3 text-2xl font-bold text-neutral-900 dark:text-white">Lit Club is on its way</h1>
          <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">
            A home for short stories, poems and essays by GoBoard students. We're putting the finishing touches
            on it. Keep an eye on announcements for the launch.
          </p>
          <button
            type="button"
            onClick={() => navigate('/browse')}
            className="mt-6 inline-flex items-center gap-2 rounded-xl bg-neutral-900 px-4 py-2.5 text-sm font-semibold text-white hover:opacity-90 dark:bg-white dark:text-neutral-900"
          >
            <ArrowLeft className="h-4 w-4" /> Back to projects
          </button>
        </div>
      </div>
    </div>
  );
};

export default LitClubComingSoonPage;
