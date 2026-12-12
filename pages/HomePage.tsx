import { XpLeaderboardList, type LevelScope } from '../components/XpLeaderboardList';
import { normalizeAcademicLevel } from '../shared/profileOptions';
import React, { useMemo, useState, useEffect, useRef, useCallback } from 'react';
import { m as motion, AnimatePresence } from 'framer-motion';
import { Project, Category, BoardNotice, CampaignConfig, SortOption } from '../types';
import { ProjectCard } from '../components/ProjectCard';
import { ProjectGridSkeleton } from '../components/Skeleton';
import { CampaignBanner, CampaignHubTab } from '../components/CampaignBanner';
import type { Campaign } from '../shared/campaigns';
import { Button } from '../components/Button';
import { useAuth } from '../contexts/AuthContext';
import {
  getBoardNotice,
  updateBoardNotice,
  subscribeToTopGitHubBuilders,
} from '../services/firestoreService';
import { useToast } from '../components/Toast';
import { CATEGORIES } from '../constants';
import {
  Search,
  Plus,
  Tag,
  Home,
  TrendingUp,
  Clock,
  MessageCircle,
  Trophy,
  Zap,
  Layers,
  Bitcoin,
  ShieldCheck,
  Cloud,
  Glasses,
  DollarSign,
  BookOpen,
  ChevronUp,
  ChevronDown,
  X,
  Bookmark,
  Sparkles,
  GitPullRequest,
  Github,
} from 'lucide-react';
import { useOutletContext, useNavigate, useNavigationType } from 'react-router-dom';
import { LIT_CLUB_LIVE } from '../shared/featureFlags';
import { usePageTitle } from '../utils/usePageTitle';
import { isFreshPageLoad } from '../utils/inAppNavigation';
import { useEscapeKey } from '../utils/useEscapeKey';

const CATEGORY_ICONS: Record<string, React.ReactNode> = {
  [Category.WEB]: <Layers className="w-4 h-4" />,
  [Category.MOBILE]: <Zap className="w-4 h-4" />,
  [Category.AI]: <Zap className="w-4 h-4" />,
  [Category.IOT]: <Zap className="w-4 h-4" />,
  [Category.GAME]: <Zap className="w-4 h-4" />,
  [Category.DATA]: <Zap className="w-4 h-4" />,
  [Category.BLOCKCHAIN]: <Bitcoin className="w-4 h-4" />,
  [Category.CYBERSECURITY]: <ShieldCheck className="w-4 h-4" />,
  [Category.DEVOPS]: <Cloud className="w-4 h-4" />,
  [Category.AR_VR]: <Glasses className="w-4 h-4" />,
  [Category.FINTECH]: <DollarSign className="w-4 h-4" />,
  [Category.EDTECH]: <BookOpen className="w-4 h-4" />,
};

export interface HomeContext {
  projects: Project[];
  firestoreReady: boolean;
  userVotes: Set<string>;
  votingPending: Set<string>;
  handleVote: (e: React.MouseEvent, projectId: string) => void;
  requireAuth: (action: () => void) => void;
  setIsSubmitModalOpen: (open: boolean) => void;
  userFavorites: Set<string>;
  handleToggleFavorite: (e: React.MouseEvent, projectId: string) => void;
  campaignConfig: CampaignConfig;
  activeCampaign: Campaign | null;
  openCampaignHub: (tab?: CampaignHubTab) => void;
  isCampaignHubOpen?: boolean;
  setIsCampaignHubOpen?: (open: boolean) => void;
  campaignHubInitialTab?: CampaignHubTab;
  searchQuery: string;
  setSearchQuery: React.Dispatch<React.SetStateAction<string>>;
  selectedCategory: string;
  setSelectedCategory: React.Dispatch<React.SetStateAction<string>>;
  sortBy: SortOption;
  setSortBy: React.Dispatch<React.SetStateAction<SortOption>>;
  showFavorites: boolean;
  setShowFavorites: React.Dispatch<React.SetStateAction<boolean>>;
  showOpenToContributions: boolean;
  setShowOpenToContributions: React.Dispatch<React.SetStateAction<boolean>>;
}

const HomePage: React.FC = () => {
  usePageTitle('Student projects');
  const {
    projects,
    firestoreReady,
    userVotes,
    votingPending,
    handleVote,
    requireAuth,
    setIsSubmitModalOpen,
    userFavorites,
    handleToggleFavorite,
    campaignConfig,
    activeCampaign,
    openCampaignHub,
    searchQuery,
    setSearchQuery,
    selectedCategory,
    setSelectedCategory,
    sortBy,
    setSortBy,
    showFavorites,
    setShowFavorites,
    showOpenToContributions,
    setShowOpenToContributions,
  } = useOutletContext<HomeContext>();
  const { user, profile } = useAuth();

  // Level / Global toggle shared by the feed and the sidebar leaderboard.
  // Defaults to the student's own level; the choice is remembered on this device.
  const myLevel = normalizeAcademicLevel(profile?.academicLevel);
  const [levelScopeChoice, setLevelScopeChoice] = useState<LevelScope | null>(() => {
    try {
      const v = localStorage.getItem('gb_level_scope');
      return v === 'level' || v === 'global' ? v : null;
    } catch {
      return null;
    }
  });
  const levelScope: LevelScope = myLevel ? levelScopeChoice ?? 'level' : 'global';
  const setLevelScope = useCallback((s: LevelScope) => {
    setLevelScopeChoice(s);
    try {
      localStorage.setItem('gb_level_scope', s);
    } catch {
      // ignore storage errors
    }
  }, []);
  const { toast } = useToast();
  const navigate = useNavigate();
  // Profiles are pages now: /u/<uid> redirects to /u/<handle> once loaded.
  const openProfile = (uid: string) => navigate(`/u/${uid}`);
  const navigationType = useNavigationType();
  const [isCategoryDropdownOpen, setIsCategoryDropdownOpen] = useState(false);
  const categoryDropdownRef = useRef<HTMLDivElement>(null);

  // Close category dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (categoryDropdownRef.current && !categoryDropdownRef.current.contains(e.target as Node)) {
        setIsCategoryDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Helper to record scroll position before navigating to a project
  const handleProjectClick = (p: Project) => {
    sessionStorage.setItem('goboard_browse_scroll_y', window.scrollY.toString());
    navigate(`/project/${p.slug || p.id}`);
  };

  // Keep sessionStorage scroll position synchronized while user scrolls on /browse
  useEffect(() => {
    // Saved once scrolling pauses: writing storage on every frame made scrolling stutter
    let timer: ReturnType<typeof setTimeout> | undefined;
    const handleScroll = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        sessionStorage.setItem('goboard_browse_scroll_y', window.scrollY.toString());
      }, 150);
    };
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      clearTimeout(timer);
      window.removeEventListener('scroll', handleScroll);
    };
  }, []);

  // Restore scroll position when returning via back/forward navigation (POP)
  // (A fresh visit is also reported as POP, so skip it: a new visit starts at the top.)
  useEffect(() => {
    if (navigationType !== 'POP' || isFreshPageLoad()) return;

    const savedYStr = sessionStorage.getItem('goboard_browse_scroll_y');
    if (!savedYStr) return;
    const targetY = parseInt(savedYStr, 10);
    if (isNaN(targetY) || targetY <= 0) return;

    let cancelled = false;
    let attempts = 0;
    const maxAttempts = 12;

    const checkAndScroll = () => {
      if (cancelled) return;

      const currentScroll = window.scrollY;
      const maxScroll = document.documentElement.scrollHeight - window.innerHeight;

      // If already at or very close to target position, done
      if (Math.abs(currentScroll - targetY) < 20) {
        return;
      }

      // If page height has expanded enough to reach target, restore
      if (maxScroll >= targetY - 40) {
        window.scrollTo({ top: targetY, behavior: 'instant' as ScrollBehavior });
      }

      attempts++;
      if (attempts < maxAttempts) {
        requestAnimationFrame(checkAndScroll);
      }
    };

    const rafId = requestAnimationFrame(checkAndScroll);

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  }, [navigationType]);

  // Sidebar state
  const [topGitHubBuilders, setTopGitHubBuilders] = useState<any[]>([]);
  const [leaderboardTab, setLeaderboardTab] = useState<'xp' | 'builders'>('xp');
  const [boardNotice, setBoardNotice] = useState<BoardNotice>({
    id: 'boardNotice',
    title: 'Board Notice',
    content: 'Post more projects to gain more XP!!',
    updatedAt: new Date().toISOString(),
  });
  const [showEditNoticeModal, setShowEditNoticeModal] = useState(false);
  const [noticeEditText, setNoticeEditText] = useState(boardNotice.content);
  const [showMobileRightPanel, setShowMobileRightPanel] = useState(false);
  useEscapeKey(() => setShowMobileRightPanel(false), showMobileRightPanel);
  useEscapeKey(() => setShowEditNoticeModal(false), showEditNoticeModal);

  const openToContributionsCount = useMemo(
    () => projects.filter(p => p.openToContributions && !p.isSuspended).length,
    [projects]
  );

  const trendingTechs = useMemo(() => {
    const techCounts: Record<string, number> = {};
    projects.forEach(project => {
      if (project.approvalStatus === 'approved' && !project.isSuspended && Array.isArray(project.techStack)) {
        project.techStack.forEach(tech => {
          if (tech) {
            techCounts[tech] = (techCounts[tech] || 0) + 1;
          }
        });
      }
    });

    return Object.entries(techCounts)
      .map(([tech, count]) => ({ tech, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 6);
  }, [projects]);

  // Defer non-critical sidebar widgets (XP leaderboard, GitHub builders, and notice)
  // until after initial page render and idle time
  useEffect(() => {
    let unsubGitHub: (() => void) | undefined;
    const runDeferred = () => {
      unsubGitHub = subscribeToTopGitHubBuilders(setTopGitHubBuilders, 5);

      getBoardNotice()
        .then(notice => notice && setBoardNotice(notice))
        .catch(err => console.warn('Failed to fetch board notice:', err));
    };

    if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
      const handle = (window as any).requestIdleCallback(runDeferred, { timeout: 1500 });
      return () => {
        (window as any).cancelIdleCallback?.(handle);
        unsubGitHub?.();
      };
    } else {
      const timer = setTimeout(runDeferred, 800);
      return () => {
        clearTimeout(timer);
        unsubGitHub?.();
      };
    }
  }, []);

  const filteredProjects = useMemo(() => {
    let filtered = projects.filter(project => {
      if (levelScope === 'level' && myLevel && normalizeAcademicLevel(project.level) !== myLevel) return false;
      if (showFavorites && !userFavorites.has(project.id)) return false;
      if (showOpenToContributions && !project.openToContributions) return false;
      const matchesSearch = project.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
                            project.studentName.toLowerCase().includes(searchQuery.toLowerCase()) ||
                            project.techStack.some(t => t.toLowerCase().includes(searchQuery.toLowerCase()));
      const matchesCategory = selectedCategory === 'All' || project.category === selectedCategory;
      return matchesSearch && matchesCategory;
    });

    return filtered.sort((a, b) => {
      switch (sortBy) {
        case 'votes':
          return b.likes - a.likes;
        case 'comments':
          return b.comments.length - a.comments.length;
        case 'newest':
        default:
          return new Date(b.datePosted).getTime() - new Date(a.datePosted).getTime();
      }
    });
  }, [projects, searchQuery, selectedCategory, sortBy, showFavorites, showOpenToContributions, userFavorites, levelScope, myLevel]);

  const handleShowProfile = (userId: string) => {
    openProfile(userId);
  };

  return (
    <div className="flex gap-8">
      {/* Main Content */}
      {/* Bottom padding below xl so the last cards clear the floating trophy button */}
      <main className="flex-grow min-w-0 pb-20 xl:pb-0">
        {/* Gacha-Style Season 1 Campaign & Quests Banner */}
        {campaignConfig && (
          <CampaignBanner
            campaignConfig={campaignConfig}
            campaign={activeCampaign}
            onOpenCampaignHub={openCampaignHub}
            onOpenPaydaySetup={() => requireAuth(() => navigate('/profile?tab=wallet'))}
            onOpenSubmitModal={() => requireAuth(() => setIsSubmitModalOpen(true))}
            onConnectGitHub={() => requireAuth(() => navigate('/profile?tab=overview'))}
            projects={projects}
            userVotes={userVotes}
          />
        )}

        {/* Header row with Category Dropdown & Filters */}
        <div className="flex flex-col md:flex-row md:items-center justify-between mb-8 gap-4">
          <div>
            <h1 className="text-2xl font-bold text-neutral-900 dark:text-neutral-100 tracking-tight">
              {showFavorites
                ? 'Favorites'
                : showOpenToContributions
                ? 'Open to Contributions'
                : selectedCategory === 'All'
                ? 'Discover Projects'
                : selectedCategory}
            </h1>
            <p className="text-sm text-neutral-400 dark:text-neutral-500 mt-1">
              {filteredProjects.length} project{filteredProjects.length !== 1 ? 's' : ''} {showOpenToContributions ? 'welcoming student pull requests & commits' : levelScope === 'level' && myLevel ? `from ${myLevel} students` : 'from GoUni students'}
            </p>
            {myLevel && (
              <div className="mt-2 inline-flex items-center gap-1 bg-neutral-100 dark:bg-neutral-800 p-0.5 rounded-lg" role="group" aria-label="Show projects from">
                {(['level', 'global'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setLevelScope(s)}
                    aria-pressed={levelScope === s}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition cursor-pointer ${
                      levelScope === s
                        ? 'bg-white dark:bg-neutral-700 text-neutral-900 dark:text-white shadow-sm'
                        : 'text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200'
                    }`}
                  >
                    {s === 'level' ? myLevel : 'All levels'}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Filter & Sort Bar */}
          <div className="flex flex-wrap items-center gap-2">
            {/* ── Category Dropdown Pill ── */}
            <div className="relative" ref={categoryDropdownRef}>
              <motion.button
                type="button"
                whileTap={{ scale: 0.97 }}
                onClick={() => setIsCategoryDropdownOpen(!isCategoryDropdownOpen)}
                className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                  selectedCategory !== 'All' && !showFavorites && !showOpenToContributions
                    ? 'bg-neutral-900 dark:bg-white text-white dark:text-neutral-950 border-neutral-900 dark:border-white shadow-sm'
                    : 'bg-white dark:bg-neutral-900 text-neutral-700 dark:text-neutral-200 border-neutral-200/80 dark:border-neutral-800 hover:border-neutral-300 dark:hover:border-neutral-700 shadow-2xs'
                }`}
              >
                {CATEGORY_ICONS[selectedCategory] || <Layers className="w-3.5 h-3.5 text-neutral-500 dark:text-neutral-400" />}
                <span>{selectedCategory === 'All' ? 'All Categories' : selectedCategory}</span>
                <motion.span
                  animate={{ rotate: isCategoryDropdownOpen ? 180 : 0 }}
                  transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                  className="inline-flex items-center"
                >
                  <ChevronDown className="w-3.5 h-3.5 text-neutral-400 dark:text-neutral-500" />
                </motion.span>
              </motion.button>

              <AnimatePresence>
                {isCategoryDropdownOpen && (
                  <motion.div
                    initial={{ opacity: 0, y: 8, scale: 0.95 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 6, scale: 0.95 }}
                    transition={{
                      duration: 0.18,
                      ease: [0.16, 1, 0.3, 1],
                    }}
                    style={{ transformOrigin: 'top right' }}
                    className="absolute left-0 sm:left-auto sm:right-0 top-full mt-2 w-64 bg-white dark:bg-neutral-900 rounded-2xl shadow-float border border-neutral-200/80 dark:border-neutral-800 p-2 z-50 overflow-hidden text-neutral-700 dark:text-neutral-200"
                  >
                    <motion.button
                      type="button"
                      whileHover={{ x: 2 }}
                      whileTap={{ scale: 0.98 }}
                      transition={{ duration: 0.12 }}
                      onClick={() => {
                        setSelectedCategory('All');
                        setShowFavorites(false);
                        setShowOpenToContributions(false);
                        setIsCategoryDropdownOpen(false);
                      }}
                      className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-medium transition-colors cursor-pointer ${
                        selectedCategory === 'All' && !showFavorites && !showOpenToContributions
                          ? 'bg-neutral-900 dark:bg-white text-white dark:text-neutral-950 font-semibold'
                          : 'text-neutral-600 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-800 hover:text-neutral-900 dark:hover:text-white'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <Layers className="w-3.5 h-3.5" /> All Categories
                      </span>
                      <span className="text-[10px] opacity-60">{projects.length}</span>
                    </motion.button>

                    <div className="my-1.5 h-px bg-neutral-100 dark:bg-neutral-800" />

                    <div className="max-h-60 overflow-y-auto space-y-0.5">
                      {CATEGORIES.map((cat) => {
                        const count = projects.filter(
                          (p) => p.category === cat && p.approvalStatus === 'approved' && !p.isSuspended
                        ).length;
                        return (
                          <motion.button
                            key={cat}
                            type="button"
                            whileHover={{ x: 2 }}
                            whileTap={{ scale: 0.98 }}
                            transition={{ duration: 0.12 }}
                            onClick={() => {
                              setSelectedCategory(cat);
                              setShowFavorites(false);
                              setShowOpenToContributions(false);
                              setIsCategoryDropdownOpen(false);
                            }}
                            className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs transition-colors cursor-pointer ${
                              selectedCategory === cat && !showFavorites && !showOpenToContributions
                                ? 'bg-neutral-900 dark:bg-white text-white dark:text-neutral-950 font-semibold'
                                : 'text-neutral-600 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-800 hover:text-neutral-900 dark:hover:text-white'
                            }`}
                          >
                            <span className="flex items-center gap-2">
                              {CATEGORY_ICONS[cat] || <Tag className="w-3.5 h-3.5" />}
                              <span>{cat}</span>
                            </span>
                            {count > 0 && (
                              <span
                                className={`text-[10px] font-medium px-1.5 py-0.5 rounded-md ${
                                  selectedCategory === cat
                                    ? 'bg-white/20 text-white'
                                    : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-500 dark:text-neutral-400'
                                }`}
                              >
                                {count}
                              </span>
                            )}
                          </motion.button>
                        );
                      })}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Open to PRs Toggle */}
            <button
              type="button"
              onClick={() => {
                setShowOpenToContributions((prev) => !prev);
                setShowFavorites(false);
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                showOpenToContributions
                  ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                  : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200/80 dark:border-emerald-800/80 hover:bg-emerald-100 dark:hover:bg-emerald-900/50'
              }`}
            >
              <GitPullRequest className="w-3.5 h-3.5" />
              <span>Open to PRs</span>
              {openToContributionsCount > 0 && (
                <span
                  className={`text-[10px] font-bold px-1.5 py-0.5 rounded-md ${
                    showOpenToContributions ? 'bg-white/25 text-white' : 'bg-emerald-200/80 dark:bg-emerald-800 text-emerald-900 dark:text-emerald-100'
                  }`}
                >
                  {openToContributionsCount}
                </span>
              )}
            </button>

            {/* Favorites Toggle (if logged in) */}
            {user && (
              <button
                type="button"
                onClick={() => {
                  setShowFavorites((prev) => !prev);
                  setShowOpenToContributions(false);
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                  showFavorites
                    ? 'bg-neutral-900 dark:bg-white text-white dark:text-neutral-950 border-neutral-900 dark:border-white shadow-sm'
                    : 'bg-white dark:bg-neutral-900 text-neutral-700 dark:text-neutral-200 border-neutral-200/80 dark:border-neutral-800 hover:bg-neutral-50 dark:hover:bg-neutral-850 shadow-2xs'
                }`}
              >
                <Bookmark className="w-3.5 h-3.5" />
                <span>Favorites</span>
                {userFavorites.size > 0 && (
                  <span
                    className={`text-[10px] font-bold px-1.5 py-0.5 rounded-md ${
                      showFavorites ? 'bg-white/25 dark:bg-neutral-900/40 text-white dark:text-neutral-950' : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300'
                    }`}
                  >
                    {userFavorites.size}
                  </span>
                )}
              </button>
            )}

            {/* Lit Club quick jump (hidden on phones, where it is in the menu) */}
            <button
              type="button"
              onClick={() => navigate('/lit-club')}
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border border-neutral-200/80 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-neutral-600 dark:text-neutral-300 hover:text-neutral-900 dark:hover:text-white hover:border-neutral-300 dark:hover:border-neutral-700 transition cursor-pointer shadow-2xs"
            >
              <BookOpen className="w-3.5 h-3.5 text-neutral-500 dark:text-neutral-400" />
              <span>Lit Club</span>
              {!LIT_CLUB_LIVE && <span className="rounded-full bg-amber-100 px-1.5 py-px text-[9px] font-bold uppercase tracking-wide text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">Soon</span>}
            </button>

            {/* Docs quick jump (hidden on phones, where it is in the menu) */}
            <button
              type="button"
              onClick={() => navigate('/docs')}
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border border-neutral-200/80 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-neutral-600 dark:text-neutral-300 hover:text-neutral-900 dark:hover:text-white hover:border-neutral-300 dark:hover:border-neutral-700 transition cursor-pointer shadow-2xs"
            >
              <BookOpen className="w-3.5 h-3.5 text-amber-500" />
              <span>Docs</span>
            </button>

            {/* Sort pills */}
            <div className="flex items-center gap-0.5 bg-neutral-100 dark:bg-neutral-900 p-0.5 rounded-xl border border-neutral-200/60 dark:border-neutral-800">
              <button
                type="button"
                onClick={() => setSortBy('newest')}
                className={`px-2.5 py-1.5 text-[11px] font-medium rounded-lg flex items-center gap-1 transition cursor-pointer ${
                  sortBy === 'newest'
                    ? 'bg-white dark:bg-neutral-800 text-neutral-900 dark:text-white shadow-sm font-semibold'
                    : 'text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200'
                }`}
              >
                <Clock className="w-3 h-3" /> New
              </button>
              <button
                type="button"
                onClick={() => setSortBy('votes')}
                className={`px-2.5 py-1.5 text-[11px] font-medium rounded-lg flex items-center gap-1 transition cursor-pointer ${
                  sortBy === 'votes'
                    ? 'bg-white dark:bg-neutral-800 text-neutral-900 dark:text-white shadow-sm font-semibold'
                    : 'text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200'
                }`}
              >
                <TrendingUp className="w-3 h-3" /> Top
              </button>
              <button
                type="button"
                onClick={() => setSortBy('comments')}
                className={`px-2.5 py-1.5 text-[11px] font-medium rounded-lg flex items-center gap-1 transition cursor-pointer ${
                  sortBy === 'comments'
                    ? 'bg-white dark:bg-neutral-800 text-neutral-900 dark:text-white shadow-sm font-semibold'
                    : 'text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200'
                }`}
              >
                <MessageCircle className="w-3 h-3" /> Comments
              </button>
            </div>
          </div>
        </div>

        {/* Mobile search */}
        <div className="md:hidden mb-6 relative">
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-neutral-400 dark:text-neutral-500 w-4 h-4" />
          <input
            type="text"
            placeholder="Search projects, students, tech..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-800 text-sm bg-neutral-50/50 dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 placeholder:text-neutral-400 dark:placeholder:text-neutral-500 focus:bg-white dark:focus:bg-neutral-850 focus:outline-none focus:ring-2 focus:ring-gouni-primary/20"
          />
        </div>

        {/* Desktop search (visible on tablet/laptop) */}
        <div className="hidden md:block lg:hidden mb-6 relative w-80">
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-neutral-400 dark:text-neutral-500 w-4 h-4" />
          <input
            type="text"
            placeholder="Search projects, students, tech..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-800 text-sm bg-neutral-50/50 dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 placeholder:text-neutral-400 dark:placeholder:text-neutral-500 focus:bg-white dark:focus:bg-neutral-850 focus:outline-none focus:ring-2 focus:ring-gouni-primary/20"
          />
        </div>

        {/* Project Grid — Upgraded to 3 responsive columns */}
        {!firestoreReady ? (
          <ProjectGridSkeleton count={6} />
        ) : filteredProjects.length > 0 ? (
          // No `layout` animation here: it re-measured every card on each keystroke
          // and filter change. Cards just fade up when they first appear.
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-10">
              {filteredProjects.map((project) => (
                <motion.div
                  key={project.id}
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
                >
                  <ProjectCard
                    project={project}
                    onClick={handleProjectClick}
                    onVote={handleVote}
                    onToggleFavorite={handleToggleFavorite}
                    voted={userVotes.has(project.id)}
                    favorited={userFavorites.has(project.id)}
                    disabled={votingPending.has(project.id) || (!!user && user.uid === (project as any).authorUid)}
                  />
                </motion.div>
              ))}
          </div>
        ) : (
          <div className="text-center py-24">
            <div className="w-16 h-16 mx-auto mb-4 bg-neutral-100 rounded-2xl flex items-center justify-center">
              {showFavorites ? <Bookmark className="w-7 h-7 text-neutral-300" /> : <Tag className="w-7 h-7 text-neutral-300" />}
            </div>
            <h3 className="text-lg font-semibold text-neutral-900 mb-1">
              {showFavorites ? 'No favorites yet' : 'No projects found'}
            </h3>
            {levelScope === 'level' && myLevel && !showFavorites && (
              <p className="text-sm text-neutral-400 mb-3">
                Nothing from {myLevel} students matches yet.{' '}
                <button type="button" onClick={() => setLevelScope('global')} className="underline font-medium text-neutral-600 dark:text-neutral-300 cursor-pointer">
                  Show all levels
                </button>
              </p>
            )}
            <p className="text-sm text-neutral-400 mb-6">
              {showFavorites ? 'Bookmark projects to save them here for quick access' : 'Be the first to submit a project in this category'}
            </p>
            {!showFavorites && (
              <Button variant="primary" className="rounded-xl" onClick={() => requireAuth(() => setIsSubmitModalOpen(true))}>
                <Plus className="w-4 h-4 mr-1.5" /> Submit Project
              </Button>
            )}
          </div>
        )}
      </main>

      {/* Right Sidebar (Desktop — sticky) */}
      <aside className="hidden xl:block w-72 shrink-0">
        <div className="sticky top-24 space-y-6 max-h-[calc(100vh-7rem)] overflow-y-auto scrollbar-hide">
          {/* Leaderboard */}
          <div className="bg-white dark:bg-neutral-900 rounded-2xl border border-neutral-200/60 dark:border-neutral-800 overflow-hidden">
            <div className="px-5 pt-4 pb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Trophy className="w-4 h-4 text-amber-500" />
                <span className="text-[13px] font-bold text-neutral-900 dark:text-neutral-100">Leaderboard</span>
              </div>
              <div className="flex items-center bg-neutral-100 dark:bg-neutral-800 p-0.5 rounded-lg border border-transparent dark:border-neutral-700/60">
                <button
                  type="button"
                  onClick={() => setLeaderboardTab('xp')}
                  className={`px-2 py-1 rounded-md text-[10px] font-semibold transition cursor-pointer ${
                    leaderboardTab === 'xp'
                      ? 'bg-white dark:bg-neutral-700 text-neutral-900 dark:text-white shadow-sm'
                      : 'text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200'
                  }`}
                >
                  Top XP
                </button>
                <button
                  type="button"
                  onClick={() => setLeaderboardTab('builders')}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-semibold transition cursor-pointer ${
                    leaderboardTab === 'builders'
                      ? 'bg-neutral-900 dark:bg-white text-white dark:text-neutral-950 shadow-sm'
                      : 'text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200'
                  }`}
                >
                  <Github className="w-2.5 h-2.5" />
                  Builders
                </button>
              </div>
            </div>
            <div className="px-2 pb-2">
              {leaderboardTab === 'xp' ? (
                <XpLeaderboardList onSelect={handleShowProfile} scope={levelScope} onScopeChange={setLevelScope} />
              ) : topGitHubBuilders.length > 0 ? (
                topGitHubBuilders.map((b, idx) => (
                  <button
                    type="button"
                    key={b.uid}
                    onClick={() => handleShowProfile(b.uid)}
                    className="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-neutral-50 dark:hover:bg-neutral-800/60 active:bg-neutral-100 dark:active:bg-neutral-800 transition-colors cursor-pointer w-full text-left"
                  >
                    <div className="relative">
                      {b.photoURL || b.githubProfile?.avatarUrl ? (
                        <img
                          src={b.photoURL || b.githubProfile?.avatarUrl || undefined}
                          alt=""
                          className="w-8 h-8 rounded-full object-cover"
                        />
                      ) : (
                        <div className="w-8 h-8 rounded-full bg-neutral-900 dark:bg-neutral-800 flex items-center justify-center text-[11px] font-bold text-white">
                          {(b.displayName || 'A').charAt(0).toUpperCase()}
                        </div>
                      )}
                      <span className={`absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full flex items-center justify-center text-[9px] font-bold border-2 border-white dark:border-neutral-900 ${
                        idx === 0 ? 'bg-emerald-500 text-white'
                        : idx === 1 ? 'bg-neutral-300 text-neutral-700'
                        : idx === 2 ? 'bg-orange-300 text-orange-800'
                        : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300'
                      }`}>
                        {idx + 1}
                      </span>
                    </div>
                    <div className="flex-grow min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[13px] font-medium text-neutral-900 dark:text-neutral-100 truncate">{b.displayName || 'Student'}</span>
                        <span className="text-[10px] text-neutral-400 dark:text-neutral-500 truncate">@{b.githubProfile.username}</span>
                      </div>
                      <div className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                        {b.githubProfile.activeCodingDays30d || 0}d active · {b.githubProfile.recentCommits30d || 0} commits (30d)
                      </div>
                    </div>
                  </button>
                ))
              ) : (
                <div className="px-4 py-6 text-center">
                  <Github className="w-6 h-6 text-neutral-300 dark:text-neutral-600 mx-auto mb-1.5" />
                  <p className="text-[12px] font-medium text-neutral-600 dark:text-neutral-400">No GitHub builders synced yet</p>
                  <p className="text-[11px] text-neutral-400 dark:text-neutral-500 mt-0.5">
                    Connect your GitHub in Profile to track coding activity &amp; earn XP!
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Notice */}
          <div className="bg-gradient-to-br from-amber-50 to-orange-50 dark:from-amber-950/40 dark:to-orange-950/40 rounded-2xl border border-amber-200/60 dark:border-amber-800/60 p-5">
            <div className="flex items-center justify-between mb-2">
              <div className="text-[11px] font-bold text-amber-600 dark:text-amber-400 uppercase tracking-wider">
                {boardNotice.title}
              </div>
              {profile?.isAdmin && (
                <button
                  onClick={() => {
                    setNoticeEditText(boardNotice.content);
                    setShowEditNoticeModal(true);
                  }}
                  className="text-[11px] text-amber-600 dark:text-amber-400 hover:text-amber-700 font-semibold cursor-pointer"
                >
                  Edit
                </button>
              )}
            </div>
            <p className="text-[13px] text-neutral-700 dark:text-neutral-300 leading-relaxed">
              {boardNotice.content}
            </p>
          </div>

          {/* Trending Tech */}
          <div className="bg-white dark:bg-neutral-900 rounded-2xl border border-neutral-200/60 dark:border-neutral-800 p-5">
            <div className="text-[13px] font-bold text-neutral-900 dark:text-neutral-100 mb-4">Trending Technologies</div>
            <div className="flex flex-wrap gap-2">
              {trendingTechs.length > 0 ? (
                trendingTechs.map(({ tech, count }) => (
                  <span key={tech} className="px-3 py-1.5 bg-neutral-50 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 text-[12px] font-medium rounded-lg border border-neutral-100 dark:border-neutral-700 hover:border-neutral-300 dark:hover:border-neutral-600 hover:bg-white dark:hover:bg-neutral-750 transition cursor-default" title={`${count} project${count !== 1 ? 's' : ''}`}>
                    {tech} <span className="text-neutral-400 dark:text-neutral-500 text-[11px]">({count})</span>
                  </span>
                ))
              ) : (
                <span className="text-[12px] text-neutral-400 dark:text-neutral-500">No technologies yet</span>
              )}
            </div>
          </div>
        </div>
      </aside>

      {/* Mobile right-panel toggle (visible below xl) */}
      <button
        onClick={() => setShowMobileRightPanel(true)}
        className="xl:hidden fixed bottom-6 right-6 z-40 w-12 h-12 bg-neutral-900 dark:bg-white text-white dark:text-neutral-950 rounded-full shadow-lg flex items-center justify-center hover:bg-neutral-800 dark:hover:bg-neutral-100 transition-colors cursor-pointer"
        title="Leaderboard & Info"
        aria-label="Show leaderboard and project info"
      >
        <Trophy className="w-5 h-5" />
      </button>

      {/* Mobile right-panel slide-up sheet */}
      {showMobileRightPanel && (
        <div className="xl:hidden fixed inset-0 z-50 bg-black/60" onClick={() => setShowMobileRightPanel(false)}>
          <div
            className="absolute bottom-0 left-0 right-0 bg-[#fafafa] dark:bg-neutral-950 text-neutral-900 dark:text-neutral-100 rounded-t-3xl max-h-[75vh] overflow-y-auto animate-slide-up p-6 space-y-5 border-t border-neutral-200 dark:border-neutral-800"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Handle bar */}
            <div className="flex justify-center mb-2">
              <div className="w-10 h-1 bg-neutral-300 dark:bg-neutral-700 rounded-full" />
            </div>

            {/* Close */}
            <button aria-label="Close"
              onClick={() => setShowMobileRightPanel(false)}
              className="absolute top-4 right-4 p-1.5 hover:bg-neutral-200 dark:hover:bg-neutral-800 rounded-lg transition-colors cursor-pointer"
            >
              <X className="w-5 h-5 text-neutral-500 dark:text-neutral-400" />
            </button>

            {/* Leaderboard */}
            <div className="bg-white dark:bg-neutral-900 rounded-2xl border border-neutral-200/60 dark:border-neutral-800 overflow-hidden">
              <div className="px-5 pt-4 pb-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Trophy className="w-4 h-4 text-amber-500" />
                  <span className="text-[13px] font-bold text-neutral-900 dark:text-neutral-100">Leaderboard</span>
                </div>
                <div className="flex items-center bg-neutral-100 dark:bg-neutral-800 p-0.5 rounded-lg border border-transparent dark:border-neutral-700/60">
                  <button
                    type="button"
                    onClick={() => setLeaderboardTab('xp')}
                    className={`px-2 py-1 rounded-md text-[10px] font-semibold transition cursor-pointer ${
                      leaderboardTab === 'xp'
                        ? 'bg-white dark:bg-neutral-700 text-neutral-900 dark:text-white shadow-sm'
                        : 'text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200'
                    }`}
                  >
                    Top XP
                  </button>
                  <button
                    type="button"
                    onClick={() => setLeaderboardTab('builders')}
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-semibold transition cursor-pointer ${
                      leaderboardTab === 'builders'
                        ? 'bg-neutral-900 dark:bg-white text-white dark:text-neutral-950 shadow-sm'
                        : 'text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200'
                    }`}
                  >
                    <Github className="w-2.5 h-2.5" />
                    Builders
                  </button>
                </div>
              </div>
              <div className="px-2 pb-2">
                {leaderboardTab === 'xp' ? (
                  <XpLeaderboardList onSelect={handleShowProfile} scope={levelScope} onScopeChange={setLevelScope} />
                ) : topGitHubBuilders.length > 0 ? (
                  topGitHubBuilders.map((b, idx) => (
                    <button
                      type="button"
                      key={b.uid}
                      onClick={() => { handleShowProfile(b.uid); setShowMobileRightPanel(false); }}
                      className="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-neutral-50 dark:hover:bg-neutral-800/60 active:bg-neutral-100 dark:active:bg-neutral-800 transition-colors cursor-pointer w-full text-left"
                    >
                      <div className="relative">
                        {b.photoURL || b.githubProfile?.avatarUrl ? (
                          <img
                            src={b.photoURL || b.githubProfile?.avatarUrl || undefined}
                            alt=""
                            className="w-8 h-8 rounded-full object-cover"
                          />
                        ) : (
                          <div className="w-8 h-8 rounded-full bg-neutral-900 dark:bg-neutral-800 flex items-center justify-center text-[11px] font-bold text-white">
                            {(b.displayName || 'A').charAt(0).toUpperCase()}
                          </div>
                        )}
                        <span className={`absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full flex items-center justify-center text-[9px] font-bold border-2 border-white dark:border-neutral-900 ${
                          idx === 0 ? 'bg-emerald-500 text-white'
                          : idx === 1 ? 'bg-neutral-300 text-neutral-700'
                          : idx === 2 ? 'bg-orange-300 text-orange-800'
                          : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300'
                        }`}>
                          {idx + 1}
                        </span>
                      </div>
                      <div className="flex-grow min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[13px] font-medium text-neutral-900 dark:text-neutral-100 truncate">{b.displayName || 'Student'}</span>
                          <span className="text-[10px] text-neutral-400 dark:text-neutral-500 truncate">@{b.githubProfile.username}</span>
                        </div>
                        <div className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                          {b.githubProfile.activeCodingDays30d || 0}d active · {b.githubProfile.recentCommits30d || 0} commits (30d)
                        </div>
                      </div>
                    </button>
                  ))
                ) : (
                  <div className="px-4 py-6 text-center">
                    <Github className="w-6 h-6 text-neutral-300 dark:text-neutral-600 mx-auto mb-1.5" />
                    <p className="text-[12px] font-medium text-neutral-600 dark:text-neutral-400">No GitHub builders synced yet</p>
                    <p className="text-[11px] text-neutral-400 dark:text-neutral-500 mt-0.5">
                      Connect your GitHub in Profile to track coding activity &amp; earn XP!
                    </p>
                  </div>
                )}
              </div>
            </div>

            {/* Notice */}
            <div className="bg-gradient-to-br from-amber-50 to-orange-50 dark:from-amber-950/40 dark:to-orange-950/40 rounded-2xl border border-amber-200/60 dark:border-amber-800/60 p-5">
              <div className="text-[11px] font-bold text-amber-600 dark:text-amber-400 uppercase tracking-wider mb-2">
                {boardNotice.title}
              </div>
              <p className="text-[13px] text-neutral-700 dark:text-neutral-300 leading-relaxed">
                {boardNotice.content}
              </p>
            </div>

            {/* Trending Tech */}
            <div className="bg-white dark:bg-neutral-900 rounded-2xl border border-neutral-200/60 dark:border-neutral-800 p-5">
              <div className="text-[13px] font-bold text-neutral-900 dark:text-neutral-100 mb-4">Trending Technologies</div>
              <div className="flex flex-wrap gap-2">
                {trendingTechs.length > 0 ? (
                  trendingTechs.map(({ tech, count }) => (
                    <span key={tech} className="px-3 py-1.5 bg-neutral-50 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 text-[12px] font-medium rounded-lg border border-neutral-100 dark:border-neutral-700">
                      {tech} <span className="text-neutral-400 dark:text-neutral-500 text-[11px]">({count})</span>
                    </span>
                  ))
                ) : (
                  <span className="text-[12px] text-neutral-400 dark:text-neutral-500">No technologies yet</span>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Edit Board Notice Modal */}
      {showEditNoticeModal && profile?.isAdmin && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-neutral-900 rounded-2xl border border-neutral-200 dark:border-neutral-800 shadow-float p-6 w-96 animate-fade-up text-neutral-900 dark:text-neutral-100">
            <h3 className="text-lg font-bold text-neutral-900 dark:text-white mb-4">Edit Board Notice</h3>
            <textarea
              value={noticeEditText}
              onChange={(e) => setNoticeEditText(e.target.value)}
              className="w-full h-32 p-3 border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-800 rounded-xl text-sm outline-none focus:ring-2 focus:ring-gouni-primary/20 text-neutral-900 dark:text-neutral-100 resize-none mb-4"
              rows={4}
              placeholder="Enter board notice content..."
            />
            <div className="flex gap-2 justify-end">
              <Button variant="outline" size="sm" onClick={() => setShowEditNoticeModal(false)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={async () => {
                  try {
                    await updateBoardNotice(noticeEditText, user!.uid);
                    setBoardNotice({ ...boardNotice, content: noticeEditText, updatedAt: new Date().toISOString() });
                    toast('Board notice updated!', 'success');
                    setShowEditNoticeModal(false);
                  } catch (err) {
                    console.error('Failed to update notice:', err);
                    toast('Failed to update notice.', 'error');
                  }
                }}
              >
                Save
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Public Profile Modal */}
    </div>
  );
};

export default HomePage;
