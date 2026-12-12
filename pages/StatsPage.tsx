import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Users,
  ShieldCheck,
  FolderGit2,
  Github,
  Zap,
  ArrowLeft,
  Trophy,
  RefreshCw,
  Building2,
  CheckCircle2,
  ExternalLink,
  Sparkles,
  GraduationCap,
} from 'lucide-react';
import { getPlatformStats, PlatformStats } from '../services/telemetryService';
import { Button } from '../components/Button';
import { ThemeToggle } from '../components/ThemeToggle';
import { VisitStats } from '../components/VisitStats';
import { usePageTitle } from '../utils/usePageTitle';

export const StatsPage: React.FC = () => {
  usePageTitle('Stats');
  const [stats, setStats] = useState<PlatformStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const fetchStats = async (isManual = false) => {
    if (isManual) setRefreshing(true);
    try {
      const data = await getPlatformStats();
      setStats(data);
      setLoadError(null);
    } catch (err) {
      console.error('Failed to load stats:', err);
      setLoadError('Could not load platform stats right now. Try refreshing in a minute.');
    } finally {
      setLoading(false);
      if (isManual) setRefreshing(false);
    }
  };

  useEffect(() => {
    fetchStats();
  }, []);

  const maxDeptCount = stats?.topDepartments.length
    ? Math.max(...stats.topDepartments.map((d) => d.count), 1)
    : 1;

  return (
    <div className="min-h-screen bg-neutral-50 dark:bg-neutral-950 text-neutral-900 dark:text-neutral-100 flex flex-col font-sans transition-colors duration-200">
      {/* ── Top Navigation Bar ── */}
      <header className="sticky top-0 z-30 bg-white/95 dark:bg-neutral-900/95 border-b border-neutral-200 dark:border-neutral-800">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Link aria-label="Return to GoBoard"
              to="/browse"
              className="p-1.5 -ml-1.5 rounded-lg text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-white transition-colors"
              title="Return to GoBoard"
            >
              <ArrowLeft className="w-5 h-5" />
            </Link>
            <div className="flex items-center gap-2.5">
              <img
                src="/logo.png"
                alt="GoBoard"
                className="w-8 h-8 rounded-lg object-contain shrink-0"
              />
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-bold text-sm tracking-tight">GoBoard</span>
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/80">
                    Telemetry
                  </span>
                </div>
                <p className="text-[11px] text-neutral-500 dark:text-neutral-400 hidden sm:block">
                  Godfrey Okoye University Student Engineering Impact
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <ThemeToggle />
            <button
              onClick={() => fetchStats(true)}
              disabled={refreshing || loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-xl bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700 transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
            <Link to="/browse">
              <Button variant="primary" className="text-xs h-8 px-3 rounded-xl font-medium">
                Explore Projects
              </Button>
            </Link>
          </div>
        </div>
      </header>

      {/* ── Main Content Container ── */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-8">
        {/* Banner Section */}
        <div className="mb-8 p-6 sm:p-8 rounded-3xl bg-gradient-to-br from-amber-500/10 via-amber-500/5 to-transparent border border-amber-500/20 relative overflow-hidden">
          <div className="relative z-10 max-w-2xl">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-amber-500/20 text-amber-800 dark:text-amber-300 mb-3">
              <GraduationCap className="w-3.5 h-3.5" />
              Faculty of Computing Platform Report
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-neutral-900 dark:text-neutral-100 mb-2">
              Student Builder Adoption & Telemetry
            </h1>
            <p className="text-sm text-neutral-600 dark:text-neutral-400 leading-relaxed">
              Real-time verified usage analytics of Godfrey Okoye University students building in
              public, collaborating on code, and documenting software projects.
            </p>
          </div>
          <div className="absolute -right-6 -bottom-6 w-44 h-44 rounded-full bg-amber-400/10 blur-2xl pointer-events-none" />
        </div>

        {loading ? (
          /* Loading Skeleton */
          <div className="space-y-6 animate-pulse">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {[1, 2, 3, 4].map((i) => (
                <div
                  key={i}
                  className="h-32 rounded-2xl bg-neutral-200 dark:bg-neutral-800/60"
                />
              ))}
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              <div className="lg:col-span-2 h-72 rounded-2xl bg-neutral-200 dark:bg-neutral-800/60" />
              <div className="h-72 rounded-2xl bg-neutral-200 dark:bg-neutral-800/60" />
            </div>
          </div>
        ) : !stats && loadError ? (
          <div className="text-center py-16 px-4 rounded-2xl border border-dashed border-neutral-200 dark:border-neutral-800 text-sm text-neutral-500 dark:text-neutral-400">
            {loadError}
          </div>
        ) : (
          stats && (
            <div className="space-y-8 animate-fade-up">
              {/* ── Primary KPI Cards ── */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {/* 1. Total Students */}
                <div className="p-5 rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-2xs">
                  <div className="flex items-center justify-between mb-3">
                    <span className="text-xs font-semibold text-neutral-500 dark:text-neutral-400">
                      Total Students
                    </span>
                    <div className="w-8 h-8 rounded-xl bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 flex items-center justify-center">
                      <Users className="w-4 h-4" />
                    </div>
                  </div>
                  <div className="text-3xl font-extrabold tracking-tight mb-1 text-neutral-900 dark:text-neutral-100">
                    {stats.totalUsers.toLocaleString()}
                  </div>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    Registered university accounts
                  </p>
                </div>

                {/* 2. Verified GoUni Students */}
                <div className="p-5 rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-2xs">
                  <div className="flex items-center justify-between mb-3">
                    <span className="text-xs font-semibold text-neutral-500 dark:text-neutral-400">
                      Verified Students
                    </span>
                    <div className="w-8 h-8 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                      <ShieldCheck className="w-4 h-4" />
                    </div>
                  </div>
                  <div className="text-3xl font-extrabold tracking-tight mb-1 text-emerald-600 dark:text-emerald-400">
                    {stats.verifiedStudents.toLocaleString()}
                  </div>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    Confirmed with student ID card
                  </p>
                </div>

                {/* 3. Projects Built */}
                <div className="p-5 rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-2xs">
                  <div className="flex items-center justify-between mb-3">
                    <span className="text-xs font-semibold text-neutral-500 dark:text-neutral-400">
                      Approved Projects
                    </span>
                    <div className="w-8 h-8 rounded-xl bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 flex items-center justify-center">
                      <FolderGit2 className="w-4 h-4" />
                    </div>
                  </div>
                  <div className="text-3xl font-extrabold tracking-tight mb-1 text-neutral-900 dark:text-neutral-100">
                    {stats.approvedProjects.toLocaleString()}
                  </div>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    {stats.totalProjectsSubmitted} total submissions
                  </p>
                </div>

                {/* 4. GitHub Connected */}
                <div className="p-5 rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-2xs">
                  <div className="flex items-center justify-between mb-3">
                    <span className="text-xs font-semibold text-neutral-500 dark:text-neutral-400">
                      GitHub Connected
                    </span>
                    <div className="w-8 h-8 rounded-xl bg-purple-50 dark:bg-purple-950/50 text-purple-600 dark:text-purple-400 flex items-center justify-center">
                      <Github className="w-4 h-4" />
                    </div>
                  </div>
                  <div className="text-3xl font-extrabold tracking-tight mb-1 text-neutral-900 dark:text-neutral-100">
                    {stats.githubConnected.toLocaleString()}
                  </div>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    Syncing commits and repositories
                  </p>
                </div>
              </div>

              {/* ── Mid Section: Department Breakdown & Platform Activity ── */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {/* Department Breakdown Bar Chart */}
                <div className="lg:col-span-2 p-6 rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-2xs">
                  <div className="flex items-center justify-between mb-6">
                    <div>
                      <h2 className="text-base font-bold text-neutral-900 dark:text-neutral-100 flex items-center gap-2">
                        <Building2 className="w-4 h-4 text-amber-500" />
                        Departmental Representation
                      </h2>
                      <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                        Active student distribution across faculties and academic programs
                      </p>
                    </div>
                    <span className="text-xs font-semibold text-neutral-400">
                      {stats.topDepartments.length} program{stats.topDepartments.length === 1 ? '' : 's'}
                    </span>
                  </div>

                  {stats.topDepartments.length === 0 ? (
                    <div className="py-12 text-center text-sm text-neutral-400">
                      Departmental data will populate as students complete onboarding.
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {stats.topDepartments.map((dept) => {
                        const percent = Math.round((dept.count / maxDeptCount) * 100);
                        return (
                          <div key={dept.name} className="space-y-1.5">
                            <div className="flex items-center justify-between text-xs font-semibold">
                              <span className="text-neutral-700 dark:text-neutral-300 truncate max-w-[280px] sm:max-w-md">
                                {dept.name}
                              </span>
                              <span className="text-neutral-500 dark:text-neutral-400 tabular-nums">
                                {dept.count} {dept.count === 1 ? 'student' : 'students'}
                              </span>
                            </div>
                            <div className="w-full h-3 rounded-full bg-neutral-100 dark:bg-neutral-800 overflow-hidden">
                              <div
                                className="h-full rounded-full bg-gradient-to-r from-amber-500 to-amber-400 transition-[width] duration-500"
                                style={{ width: `${Math.max(percent, 6)}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Platform Engagement Metrics */}
                <div className="p-6 rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-2xs flex flex-col justify-between">
                  <div>
                    <h2 className="text-base font-bold text-neutral-900 dark:text-neutral-100 mb-1 flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-amber-500" />
                      Engagement Highlights
                    </h2>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400 mb-6">
                      Healthy peer review and skills milestones
                    </p>

                    <div className="space-y-4">
                      <div className="p-3.5 rounded-2xl bg-neutral-50 dark:bg-neutral-800/50 border border-neutral-200/60 dark:border-neutral-800 flex items-center justify-between">
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 flex items-center justify-center">
                            <Trophy className="w-4 h-4" />
                          </div>
                          <div>
                            <div className="text-xs font-semibold text-neutral-800 dark:text-neutral-200">
                              Quest Completions
                            </div>
                            <div className="text-[11px] text-neutral-400">
                              Terminal & Git proficiency
                            </div>
                          </div>
                        </div>
                        <span className="text-base font-extrabold tabular-nums">
                          {stats.questCompletions}
                        </span>
                      </div>

                      <div className="p-3.5 rounded-2xl bg-neutral-50 dark:bg-neutral-800/50 border border-neutral-200/60 dark:border-neutral-800 flex items-center justify-between">
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 rounded-xl bg-blue-100 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 flex items-center justify-center">
                            <Zap className="w-4 h-4" />
                          </div>
                          <div>
                            <div className="text-xs font-semibold text-neutral-800 dark:text-neutral-200">
                              Peer Votes Cast
                            </div>
                            <div className="text-[11px] text-neutral-400">
                              Student review activity
                            </div>
                          </div>
                        </div>
                        <span className="text-base font-extrabold tabular-nums">
                          {stats.totalVotes}
                        </span>
                      </div>

                      <div className="p-3.5 rounded-2xl bg-neutral-50 dark:bg-neutral-800/50 border border-neutral-200/60 dark:border-neutral-800 flex items-center justify-between">
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 flex items-center justify-center">
                            <CheckCircle2 className="w-4 h-4" />
                          </div>
                          <div>
                            <div className="text-xs font-semibold text-neutral-800 dark:text-neutral-200">
                              Onboarded Students
                            </div>
                            <div className="text-[11px] text-neutral-400">
                              Configured developer profile
                            </div>
                          </div>
                        </div>
                        <span className="text-base font-extrabold tabular-nums">
                          {stats.onboardedStudents}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="mt-6 pt-4 border-t border-neutral-100 dark:border-neutral-800 text-[11px] text-neutral-400 text-center">
                    Data updates continuously as students interact with GoBoard.
                  </div>
                </div>
              </div>

              <VisitStats />

              {/* ── Institution Proof Callout for Leadership & VC ── */}
              <div className="p-6 rounded-3xl bg-neutral-900 text-white dark:bg-neutral-850 dark:border dark:border-neutral-800 shadow-md">
                <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <h3 className="text-base font-bold flex items-center gap-2">
                      <GraduationCap className="w-5 h-5 text-amber-400" />
                      Godfrey Okoye University Academic Integration
                    </h3>
                    <p className="text-xs text-neutral-300 max-w-2xl leading-relaxed">
                      GoBoard provides verifiable academic proof of work for computing students.
                      Every approved project connects to a public GitHub repository, enforces academic
                      integrity through ID card verification, and rewards sustained effort via a
                      tamper-resistant XP ledger.
                    </p>
                  </div>
                  <Link to="/browse">
                    <button className="px-5 py-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-neutral-950 font-bold text-xs transition-colors shrink-0 cursor-pointer">
                      View Live Board
                    </button>
                  </Link>
                </div>
              </div>

              {/* Timestamp & Disclaimer */}
              <div className="text-center text-xs text-neutral-400 space-y-1 pt-4">
                <p>
                  Telemetry snapshot generated: {new Date(stats.generatedAt).toLocaleString()}
                </p>
                <p className="text-[11px] text-neutral-400/80">
                  Built by students, for students • Faculty of Computing • Godfrey Okoye University,
                  Enugu
                </p>
              </div>
            </div>
          )
        )}
      </main>
    </div>
  );
};

export default StatsPage;
