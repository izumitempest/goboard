import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Trophy, Flag, Loader2, Globe, ChevronDown } from 'lucide-react';
import type { QueryDocumentSnapshot, DocumentData } from 'firebase/firestore';
import {
  fetchLeaderboardPage,
  getLeaderboardRank,
  getPioneers,
  type LeaderboardEntry,
  type LeaderboardMetric,
} from '../services/firestoreService';
import { ACADEMIC_LEVELS, normalizeAcademicLevel } from '../shared/profileOptions';
import { BADGES, PIONEER_XP, levelKey } from '../shared/badges';
import { BadgeIcon, TopBadges } from '../components/BadgeIcon';
import { useAuth } from '../contexts/AuthContext';
import { getRank } from '../services/utils';
import { usePageTitle } from '../utils/usePageTitle';

const PAGE_SIZE = 25;
const MAX_ROWS = 100;

const scopeLabel = (scope: string) => (scope === 'global' ? 'Global' : scope.replace(' Level', 'L'));

const LeaderboardPage: React.FC = () => {
  usePageTitle('Leaderboard');
  const { user, profile } = useAuth();
  const [params, setParams] = useSearchParams();
  const myLevel = normalizeAcademicLevel(profile?.academicLevel);

  const scope = params.get('level') || myLevel || 'global';
  const metric: LeaderboardMetric = params.get('view') === 'all-time' ? 'xp' : 'seasonXp';

  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [cursor, setCursor] = useState<QueryDocumentSnapshot<DocumentData> | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [myRank, setMyRank] = useState<number | null>(null);
  const [pioneers, setPioneers] = useState<Record<string, string>>({});
  const requestId = useRef(0);

  const setScope = (next: string) => {
    const p = new URLSearchParams(params);
    p.set('level', next);
    setParams(p, { replace: true });
  };
  const setMetric = (next: LeaderboardMetric) => {
    const p = new URLSearchParams(params);
    p.set('view', next === 'xp' ? 'all-time' : 'season');
    setParams(p, { replace: true });
  };

  useEffect(() => {
    getPioneers().then(setPioneers);
  }, []);

  useEffect(() => {
    const id = ++requestId.current;
    setLoading(true);
    setError(null);
    fetchLeaderboardPage(scope, metric, PAGE_SIZE)
      .then((page) => {
        if (id !== requestId.current) return;
        setEntries(page.entries);
        setCursor(page.cursor);
        setHasMore(page.hasMore);
      })
      .catch((err) => {
        console.error('Leaderboard failed:', err);
        if (id === requestId.current) setError('Could not load the leaderboard. Please try again.');
      })
      .finally(() => id === requestId.current && setLoading(false));
  }, [scope, metric]);

  // The signed-in student's own position, pinned at the bottom.
  const myScore = metric === 'xp' ? profile?.xp || 0 : profile?.seasonXp || 0;
  const inThisBoard = !!user && (scope === 'global' || scope === myLevel);
  useEffect(() => {
    if (!inThisBoard) {
      setMyRank(null);
      return;
    }
    let cancelled = false;
    getLeaderboardRank(scope, metric, myScore)
      .then((r) => !cancelled && setMyRank(r))
      .catch(() => !cancelled && setMyRank(null));
    return () => {
      cancelled = true;
    };
  }, [inThisBoard, scope, metric, myScore]);

  const loadMore = useCallback(async () => {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await fetchLeaderboardPage(scope, metric, PAGE_SIZE, cursor);
      setEntries((prev) => [...prev, ...page.entries].slice(0, MAX_ROWS));
      setCursor(page.cursor);
      setHasMore(page.hasMore && entries.length + page.entries.length < MAX_ROWS);
    } finally {
      setLoadingMore(false);
    }
  }, [cursor, loadingMore, scope, metric, entries.length]);

  const ranked = useMemo(() => entries.filter((e) => (metric === 'xp' ? e.xp : e.seasonXp) > 0), [entries, metric]);
  const meVisible = !!user && ranked.some((e) => e.uid === user.uid);
  const levelPioneerUid = scope !== 'global' ? pioneers[levelKey(scope)] : undefined;

  return (
    <div className="max-w-3xl mx-auto pb-24">
      <div className="flex items-center gap-3 mb-6">
        <div className="w-10 h-10 rounded-2xl bg-amber-100 dark:bg-amber-950/50 flex items-center justify-center">
          <Trophy className="w-5 h-5 text-amber-600 dark:text-amber-400" />
        </div>
        <div>
          <h1 className="text-2xl font-bold text-neutral-900 dark:text-white">Leaderboard</h1>
          <p className="text-sm text-neutral-500 dark:text-neutral-400">
            {metric === 'seasonXp' ? 'This season' : 'All time'} · {scope === 'global' ? 'Everyone' : scope}
          </p>
        </div>
      </div>

      {/* Scope tabs */}
      <div className="flex flex-wrap items-center gap-2 mb-3">
        {[...ACADEMIC_LEVELS, 'global'].map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setScope(s)}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer inline-flex items-center gap-1 ${
              scope === s
                ? 'bg-neutral-900 dark:bg-white text-white dark:text-neutral-950 border-neutral-900 dark:border-white'
                : 'border-neutral-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300 hover:border-neutral-400'
            }`}
          >
            {s === 'global' && <Globe className="w-3.5 h-3.5" />}
            {scopeLabel(s)}
            {s === myLevel && <span className="text-[10px] opacity-70">(you)</span>}
          </button>
        ))}
      </div>

      <div className="inline-flex bg-neutral-100 dark:bg-neutral-800 p-0.5 rounded-lg mb-5">
        {(['seasonXp', 'xp'] as LeaderboardMetric[]).map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => setMetric(m)}
            className={`px-3 py-1 rounded-md text-xs font-semibold cursor-pointer ${
              metric === m ? 'bg-white dark:bg-neutral-700 text-neutral-900 dark:text-white shadow-sm' : 'text-neutral-500'
            }`}
          >
            {m === 'seasonXp' ? 'Season' : 'All time'}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="py-16 flex justify-center">
          <Loader2 className="w-6 h-6 animate-spin text-neutral-400" />
        </div>
      ) : error ? (
        <p className="py-12 text-center text-sm text-red-600 dark:text-red-400">{error}</p>
      ) : ranked.length === 0 ? (
        <PioneerEmptyState level={scope} />
      ) : (
        <ol className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 divide-y divide-neutral-100 dark:divide-neutral-800 overflow-hidden">
          {ranked.map((e, i) => (
            <Row
              key={e.uid}
              entry={e}
              position={i + 1}
              score={metric === 'xp' ? e.xp : e.seasonXp}
              isMe={e.uid === user?.uid}
              isPioneer={e.uid === levelPioneerUid}
            />
          ))}
        </ol>
      )}

      {!loading && hasMore && ranked.length < MAX_ROWS && (
        <button
          type="button"
          onClick={loadMore}
          disabled={loadingMore}
          className="mt-4 mx-auto flex items-center gap-1.5 text-sm font-semibold text-neutral-500 hover:text-neutral-900 dark:hover:text-white cursor-pointer disabled:opacity-60"
        >
          {loadingMore ? <Loader2 className="w-4 h-4 animate-spin" /> : <ChevronDown className="w-4 h-4" />}
          Show more
        </button>
      )}

      {/* Your position, pinned */}
      {inThisBoard && profile && myRank !== null && !meVisible && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 w-[min(46rem,calc(100%-2rem))] z-30">
          <ol className="rounded-2xl border border-amber-300 dark:border-amber-800 bg-white/95 dark:bg-neutral-900/95 shadow-lg overflow-hidden">
            <Row
              entry={{
                uid: profile.uid,
                handle: profile.handle || null,
                displayName: profile.displayName,
                photoURL: profile.photoURL,
                xp: profile.xp,
                seasonXp: profile.seasonXp,
                academicLevel: profile.academicLevel || '',
                badges: profile.badges || [],
              }}
              position={myRank}
              score={myScore}
              isMe
              isPioneer={profile.uid === levelPioneerUid}
            />
          </ol>
        </div>
      )}
    </div>
  );
};

const PODIUM_STYLES = [
  'bg-amber-400 text-amber-900',
  'bg-neutral-300 text-neutral-700',
  'bg-orange-300 text-orange-800',
];

const Row: React.FC<{ entry: LeaderboardEntry; position: number; score: number; isMe: boolean; isPioneer: boolean }> = ({
  entry,
  position,
  score,
  isMe,
  isPioneer,
}) => (
  <li>
    <Link
      to={`/u/${entry.handle || entry.uid}`}
      className={`flex items-center gap-3 px-4 py-3 hover:bg-neutral-50 dark:hover:bg-neutral-800/60 transition-colors ${
        isMe ? 'bg-amber-50/70 dark:bg-amber-950/20' : ''
      }`}
    >
      <span className="w-8 shrink-0 flex justify-center">
        {position <= 3 ? (
          // Gold, silver and bronze, matching the leaderboard in the Browse sidebar.
          <span
            className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold tabular-nums ${PODIUM_STYLES[position - 1]}`}
            aria-label={`Rank ${position}`}
          >
            {position}
          </span>
        ) : (
          <span className="text-sm font-bold tabular-nums text-neutral-400">{position}</span>
        )}
      </span>
      {entry.photoURL ? (
        <img src={entry.photoURL} alt="" className="w-9 h-9 rounded-full object-cover" />
      ) : (
        <div className="w-9 h-9 rounded-full bg-neutral-200 dark:bg-neutral-700 flex items-center justify-center text-xs font-bold text-neutral-600 dark:text-neutral-300">
          {entry.displayName.charAt(0).toUpperCase()}
        </div>
      )}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5">
          <span className="text-sm font-semibold text-neutral-900 dark:text-white truncate">
            {entry.displayName}
            {isMe && <span className="text-xs font-normal text-neutral-500"> (you)</span>}
          </span>
          {isPioneer && !entry.badges.some((b) => b.id === 'pioneer') && <BadgeIcon id="pioneer" size="xs" />}
          <TopBadges badges={entry.badges} />
        </div>
        <div className="text-xs text-neutral-500 truncate">
          {[entry.handle && `@${entry.handle}`, entry.academicLevel, getRank(entry.xp)].filter(Boolean).join(' · ')}
        </div>
      </div>
      <span className="text-sm font-bold text-neutral-900 dark:text-white tabular-nums">{score.toLocaleString()} XP</span>
    </Link>
  </li>
);

const PioneerEmptyState: React.FC<{ level: string }> = ({ level }) => (
  <div className="rounded-2xl border border-dashed border-amber-300 dark:border-amber-800 bg-amber-50/60 dark:bg-amber-950/20 p-8 text-center">
    <div className="flex justify-center mb-3">
      <BadgeIcon id="pioneer" size="lg" />
    </div>
    <p className="text-base font-bold text-neutral-900 dark:text-white flex items-center justify-center gap-1.5">
      <Flag className="w-4 h-4 text-amber-500" /> Be the Pioneer
    </p>
    <p className="text-sm text-neutral-600 dark:text-neutral-300 mt-1 max-w-md mx-auto">
      {level === 'global'
        ? 'Nobody has earned XP this season yet.'
        : `Nobody in ${level} is on the board yet. The first to reach ${PIONEER_XP} XP earns the ${BADGES.pioneer.name} badge, for good.`}
    </p>
    <Link to="/browse" className="inline-block mt-4 text-sm font-semibold text-amber-700 dark:text-amber-300 underline underline-offset-2">
      Start earning XP
    </Link>
  </div>
);

export default LeaderboardPage;
