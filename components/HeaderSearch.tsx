import React, { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { useEscapeKey } from '../utils/useEscapeKey';

const INPUT_CLASS =
  'w-full pl-10 pr-4 py-2 rounded-xl border border-neutral-200 dark:border-neutral-800 focus:outline-none focus:ring-2 focus:ring-gouni-primary/20 focus:border-gouni-primary/40 text-sm transition bg-neutral-50/50 dark:bg-neutral-900/60 focus:bg-white dark:focus:bg-neutral-850 placeholder:text-neutral-400 dark:placeholder:text-neutral-500 text-neutral-900 dark:text-neutral-100';

interface Props {
  value: string;
  onChange: (value: string) => void;
}

/**
 * Header search. A full box on wide screens (xl+), where it shrinks to fit the space
 * left by the nav and account buttons. On medium screens (md to xl) it collapses to an
 * icon that opens the box in a small dropdown, so the header never overflows.
 * Phones use the search box on the browse page instead.
 */
export const HeaderSearch: React.FC<Props> = ({ value, onChange }) => {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);
  useEscapeKey(() => setOpen(false), open);

  return (
    <>
      {/* Wide screens: full box that can shrink */}
      <div className="hidden xl:block relative flex-1 min-w-40 max-w-80">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400 dark:text-neutral-500 w-4 h-4" />
        <input
          type="search"
          aria-label="Search projects, students, tech"
          placeholder="Search projects, students, tech..."
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={INPUT_CLASS}
        />
      </div>

      {/* Medium screens: icon that opens the box */}
      <div ref={wrapRef} className="hidden md:block xl:hidden relative shrink-0">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-label="Search"
          aria-expanded={open}
          className="relative p-2 rounded-xl text-neutral-500 hover:text-neutral-900 hover:bg-neutral-100 dark:text-neutral-400 dark:hover:text-white dark:hover:bg-neutral-800 transition-colors cursor-pointer"
        >
          <Search className="w-4 h-4" />
          {value && <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-amber-500" aria-hidden="true" />}
        </button>
        {open && (
          <div className="absolute left-0 top-11 z-50 w-80 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 shadow-float p-2">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400 dark:text-neutral-500 w-4 h-4" />
              <input
                ref={inputRef}
                type="search"
                aria-label="Search projects, students, tech"
                placeholder="Search projects, students, tech..."
                value={value}
                onChange={(e) => onChange(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && setOpen(false)}
                className={`${INPUT_CLASS} pr-9 [&::-webkit-search-cancel-button]:appearance-none`}
              />
              {value && (
                <button
                  type="button"
                  onClick={() => {
                    onChange('');
                    inputRef.current?.focus();
                  }}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-md text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </>
  );
};
