import React, { useState, useEffect, useMemo, useRef } from 'react';
import { m as motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import {
  CampaignConfig,
  CampaignSubmission,
  Project,
} from '../types';
import {
  ACTIVE_QUESTS,
  QuestTaskCheckResult,
  type QuestId,
} from '../shared/questsConfig';
import { CampaignHubTab } from './CampaignBanner';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from './Toast';
import {
  campaignPhase,
  canVoteInCampaign,
  rubricTotal,
  type Campaign,
} from '../shared/campaigns';
import { CampaignCountdown, PHASE_LABEL, useNow } from './CampaignCountdown';
import { SimpleMarkdown } from './SimpleMarkdown';
import {
  submitCampaignDesign,
  subscribeToCampaignSubmissions,
  toggleCampaignSubmissionVote,
} from '../services/firestoreService';
import {
  runQuestChecker,
  validateCampaignRepo,
} from '../services/xpClient';
import {
  X,
  Upload,
  Target,
  FileText,
  Sparkles,
  CheckCircle2,
  Clock,
  AlertCircle,
  Lock,
  Unlock,
  Trash2,
  ArrowRight,
  ShieldCheck,
  Trophy,
  ExternalLink,
  Github,
  Rocket,
  Compass,
  GitPullRequest,
  Award,
  Terminal,
  BookOpen,
  Play,
  Loader2,
  Palette,
  Users,
  Heart,
  Figma,
} from 'lucide-react';
import { useEscapeKey } from '../utils/useEscapeKey';

const MODAL_ANIM_MS = 180;

interface CampaignHubModalProps {
  initialTab?: CampaignHubTab;
  campaignConfig: CampaignConfig;
  /** The featured campaign, or null when none is published. */
  campaign: Campaign | null;
  onClose: () => void;
  onOpenPaydaySetup: () => void;
  onRequireAuth: () => void;
  onOpenSubmitModal?: () => void;
  projects?: Project[];
  userVotes?: Set<string>;
  onVoteProject?: (e: React.MouseEvent, projectId: string) => void;
}

export const CampaignHubModal: React.FC<CampaignHubModalProps> = ({
  initialTab = 'quests',
  campaign,
  onClose,
  onRequireAuth,
  onOpenSubmitModal,
  projects = [],
  userVotes = new Set(),
}) => {
  const { user, profile, connectGitHubWithOAuth, updateLocalProfile, refreshProfile } = useAuth();
  const { toast } = useToast();

  const [activeTab, setActiveTab] = useState<CampaignHubTab>(initialTab);
  useEscapeKey(onClose);
  const [connectingGitHub, setConnectingGitHub] = useState(false);
  const [adminPreviewUnlocked, setAdminPreviewUnlocked] = useState(false);

  // Active Quest Checker state
  const [checkingQuestId, setCheckingQuestId] = useState<string | null>(null);
  const [questCheckOutputs, setQuestCheckOutputs] = useState<
    Record<
      string,
      {
        allPassed: boolean;
        xpAwarded: number;
        repoUrl?: string;
        results: QuestTaskCheckResult[];
      }
    >
  >({});

  // Campaign Submissions Showcase state
  const [submissions, setSubmissions] = useState<CampaignSubmission[]>([]);
  const [votingId, setVotingId] = useState<string | null>(null);

  // Campaign Submission Form state
  const [teamSize, setTeamSize] = useState<'solo' | 'duo'>('solo');
  const [partnerUsername, setPartnerUsername] = useState('');
  const [repoUrl, setRepoUrl] = useState('');
  const [figmaUrl, setFigmaUrl] = useState('');
  const [pitchSummary, setPitchSummary] = useState('');
  const [validatingRepo, setValidatingRepo] = useState(false);
  const [repoValidationInfo, setRepoValidationInfo] = useState<{
    valid: boolean;
    wordCount: number;
    repoFullName: string;
  } | null>(null);
  const [submittingDesign, setSubmittingDesign] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Start the Firestore listener after the open animation, so the snapshot work
  // doesn't compete with the first frames of the modal.
  useEffect(() => {
    let unsub: (() => void) | null = null;
    const timer = setTimeout(() => {
      if (!campaign) {
        setSubmissions([]);
        return;
      }
      unsub = subscribeToCampaignSubmissions(
        (items) => setSubmissions(items),
        'approved_or_winner',
        user?.uid,
        campaign.id
      );
    }, MODAL_ANIM_MS);
    return () => {
      clearTimeout(timer);
      unsub?.();
    };
  }, [user?.uid, campaign?.id]);

  const reduceMotion = useReducedMotion();

  // Starter Checklist & Quest Progress
  const isForgeConnected = Boolean(profile?.githubProfile?.username);
  const userProjects = useMemo(
    () => (user ? projects.filter((p) => p.authorUid === user.uid) : []),
    [projects, user]
  );
  const isFirstShipDone = userProjects.length > 0;
  const scoutCount = userVotes ? Math.min(userVotes.size, 3) : 0;
  const isCampusScoutDone = scoutCount >= 3;
  const isOpenSourcePioneerDone = userProjects.some((p) => p.openToContributions);

  const completedQuests = profile?.completedQuests || [];
  const isQuest1Done = completedQuests.includes('quest_1_baby_steps');
  const isQuest2Done = completedQuests.includes('quest_2_shell_basics');

  const now = useNow(30_000);
  const phase = campaign ? campaignPhase(campaign, now) : null;
  const votingOpen = campaign ? canVoteInCampaign(campaign, now) : false;
  const minXp = campaign?.minXp ?? 100;
  const seasonLabel = `Season ${campaign?.season ?? 1}`;

  const userXp = profile?.xp || 0;
  const hasRequiredXp = userXp >= minXp;
  const isCampaignUnlocked = hasRequiredXp || (Boolean(profile?.isAdmin) && adminPreviewUnlocked);
  const campaignXpPercent = minXp > 0 ? Math.min(100, Math.round((userXp / minXp) * 100)) : 100;
  const winners = submissions.filter((x) => x.status === 'winner');

  const handleConnectGitHub = async () => {
    if (!user) {
      onRequireAuth();
      return;
    }
    setConnectingGitHub(true);
    try {
      await connectGitHubWithOAuth();
      toast('GitHub account connected!', 'success');
    } catch (err: any) {
      toast(err?.message || 'Failed to connect GitHub', 'error');
    } finally {
      setConnectingGitHub(false);
    }
  };

  const handleRunChecker = async (questId: QuestId) => {
    if (!user) {
      onRequireAuth();
      return;
    }
    if (!isForgeConnected) {
      toast('Please link your GitHub account first so the Checker can inspect your GoQuests repo.', 'error');
      return;
    }

    setCheckingQuestId(questId);
    try {
      const res = await runQuestChecker(questId);
      setQuestCheckOutputs((prev) => ({
        ...prev,
        [questId]: {
          allPassed: res.allPassed,
          xpAwarded: res.xpAwarded || 0,
          repoUrl: res.repoUrl,
          results: res.results || [],
        },
      }));

      if (res.allPassed) {
        const updatedQuests = Array.from(new Set([...completedQuests, questId]));
        const effectiveXp =
          typeof res.newTotalXp === 'number'
            ? res.newTotalXp
            : (profile?.xp || 0) + (res.xpAwarded || 0);
        const effectiveSeasonXp =
          typeof res.newTotalSeasonXp === 'number'
            ? res.newTotalSeasonXp
            : (profile?.seasonXp || 0) + (res.xpAwarded || 0);

        updateLocalProfile({
          completedQuests: updatedQuests,
          ...(res.xpAwarded > 0 || typeof res.newTotalXp === 'number'
            ? {
                xp: effectiveXp,
                seasonXp: effectiveSeasonXp,
              }
            : {}),
        });

        refreshProfile(true).catch(() => {});

        if (res.xpAwarded > 0) {
          toast(`🎉 Quest passed! +${res.xpAwarded} XP awarded!`, 'success');
        } else {
          toast('All quest checks passed!', 'success');
        }
      } else {
        toast('Some checks did not pass yet. Review the terminal output below.', 'error');
      }
    } catch (err: any) {
      toast(err?.message || 'Could not run Quest Checker.', 'error');
    } finally {
      setCheckingQuestId(null);
    }
  };

  const handleValidateRepo = async () => {
    setFormError(null);
    setRepoValidationInfo(null);
    if (!campaign) return;
    if (!repoUrl.trim() || !figmaUrl.trim()) {
      setFormError(`Please enter both your GitHub repository URL and your ${campaign.linkLabel} first.`);
      return;
    }

    setValidatingRepo(true);
    try {
      const res = await validateCampaignRepo(campaign.id, repoUrl.trim(), figmaUrl.trim());
      setRepoValidationInfo({
        valid: res.valid,
        wordCount: res.wordCount,
        repoFullName: res.repoFullName,
      });
      toast(`Verified ${res.repoFullName} (${res.wordCount}-word README pitch)!`, 'success');
    } catch (err: any) {
      setFormError(err?.message || 'Repository validation failed.');
    } finally {
      setValidatingRepo(false);
    }
  };

  const handleSubmitCampaignDesign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !profile) {
      onRequireAuth();
      return;
    }
    setFormError(null);
    if (!campaign) return;

    if (phase !== 'open' && !profile.isAdmin) {
      setFormError(`${campaign.title} is not taking entries right now.`);
      return;
    }
    if (!isCampaignUnlocked) {
      setFormError(`You need at least ${minXp} XP to enter ${campaign.title}.`);
      return;
    }

    if (!repoUrl.trim()) {
      setFormError('Please enter your public GitHub repository URL.');
      return;
    }
    if (!figmaUrl.trim()) {
      setFormError(`Please enter your ${campaign.linkLabel}.`);
      return;
    }
    if (!pitchSummary.trim() || pitchSummary.trim().length < 30) {
      setFormError('Please provide a short pitch summary (at least 30 characters) for the showcase card.');
      return;
    }
    if (teamSize === 'duo' && !partnerUsername.trim()) {
      setFormError('Please enter your duo partner’s @username or display name.');
      return;
    }

    setSubmittingDesign(true);
    try {
      // Ensure repo + README pitch passes server validation
      const validation = await validateCampaignRepo(campaign.id, repoUrl.trim(), figmaUrl.trim());
      setRepoValidationInfo({
        valid: validation.valid,
        wordCount: validation.wordCount,
        repoFullName: validation.repoFullName,
      });

      await submitCampaignDesign({
        campaign,
        authorUid: user.uid,
        displayName: profile.displayName || user.displayName || 'Student',
        authorPhotoURL: profile.photoURL || user.photoURL || null,
        teamSize,
        partnerUsername: teamSize === 'duo' ? partnerUsername.trim() : undefined,
        repoUrl: repoUrl.trim(),
        figmaUrl: figmaUrl.trim(),
        pitchSummary: pitchSummary.trim(),
      });

      toast('Entry submitted! Admins will review it shortly.', 'success');
      setRepoUrl('');
      setFigmaUrl('');
      setPitchSummary('');
      setPartnerUsername('');
      setRepoValidationInfo(null);
      setActiveTab('submissions');
    } catch (err: any) {
      setFormError(err?.message || 'Failed to submit your entry.');
    } finally {
      setSubmittingDesign(false);
    }
  };

  const handleVoteSubmission = async (submissionId: string) => {
    if (!user) {
      onRequireAuth();
      return;
    }
    setVotingId(submissionId);
    try {
      await toggleCampaignSubmissionVote(submissionId, user.uid);
    } catch (err: any) {
      toast(err?.message || 'Failed to toggle vote', 'error');
    } finally {
      setVotingId(null);
    }
  };

  // Reusable Locked 100 XP Component (spoiler-free)
  const renderLockedCampaignVault = () => (
    <div className="p-6 sm:p-8 rounded-2xl bg-neutral-50 dark:bg-neutral-900 border border-neutral-200/80 dark:border-neutral-800 space-y-6 text-center max-w-xl mx-auto my-4">
      <div className="w-12 h-12 rounded-xl bg-neutral-200/70 dark:bg-neutral-800 flex items-center justify-center mx-auto text-neutral-600 dark:text-neutral-300">
        <Lock className="w-5 h-5" />
      </div>
      <div className="space-y-1.5">
        <div className="text-[11px] font-mono font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
          {seasonLabel} · Campaign
        </div>
        <h3 className="text-xl font-bold tracking-tight text-neutral-900 dark:text-white">
          Unlocks at {minXp} XP
        </h3>
        <p className="text-xs sm:text-sm text-neutral-500 dark:text-neutral-400 max-w-md mx-auto leading-relaxed">
          Reach <strong>{minXp} XP</strong> to unlock the campaign brief, requirements and entry form.
        </p>
      </div>

      {/* Live XP Progress Bar */}
      <div className="max-w-md mx-auto bg-white dark:bg-neutral-950 p-4 rounded-xl border border-neutral-200/80 dark:border-neutral-800 space-y-3 text-left">
        <div className="flex items-center justify-between text-xs font-semibold">
          <span className="text-neutral-600 dark:text-neutral-400">Qualification Progress</span>
          <span className="font-mono text-neutral-900 dark:text-white tabular-nums">
            {userXp} / {minXp} XP ({campaignXpPercent}%)
          </span>
        </div>
        <div className="w-full h-2 bg-neutral-200 dark:bg-neutral-800 rounded-full overflow-hidden">
          <div
            className="h-full bg-neutral-900 dark:bg-white rounded-full transition-[width] duration-500"
            style={{ width: `${campaignXpPercent}%` }}
          />
        </div>
        <div className="divide-y divide-neutral-100 dark:divide-neutral-800/80 pt-1 text-xs text-neutral-600 dark:text-neutral-400">
          <div className="py-1.5 flex items-center justify-between">
            <span>1. Complete Onboarding Setup</span>
            <span className="font-mono font-semibold text-neutral-900 dark:text-neutral-200">
              {profile?.onboardingCompletedAt ? '✓ +25 XP' : '+25 XP'}
            </span>
          </div>
          <div className="py-1.5 flex items-center justify-between">
            <span>2. Pass Quest 01: Baby Steps</span>
            <span className="font-mono font-semibold text-neutral-900 dark:text-neutral-200">
              {isQuest1Done ? '✓ +25 XP' : '+25 XP'}
            </span>
          </div>
          <div className="py-1.5 flex items-center justify-between">
            <span>3. Pass Quest 02: 0x00. Shell Basics</span>
            <span className="font-mono font-semibold text-neutral-900 dark:text-neutral-200">
              {isQuest2Done ? '✓ +50 XP' : '+50 XP'}
            </span>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-center gap-2.5">
        <button
          type="button"
          onClick={() => setActiveTab('quests')}
          className="px-5 py-2.5 rounded-xl bg-neutral-900 hover:bg-neutral-800 dark:bg-white dark:hover:bg-neutral-200 text-white dark:text-neutral-950 font-semibold text-xs sm:text-sm transition-colors inline-flex items-center gap-2 cursor-pointer"
        >
          <Terminal className="w-4 h-4" />
          Go to Quests
          <ArrowRight className="w-3.5 h-3.5" />
        </button>

        {profile?.isAdmin && (
          <button
            type="button"
            onClick={() => setAdminPreviewUnlocked(true)}
            className="px-4 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-800 hover:bg-white dark:hover:bg-neutral-800 text-neutral-600 dark:text-neutral-300 font-medium text-xs transition-colors cursor-pointer"
          >
            Admin Preview
          </button>
        )}
      </div>
    </div>
  );

  return (
    <motion.div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/60"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: MODAL_ANIM_MS / 1000, ease: 'easeOut' }}
    >
      <motion.div
        initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.98, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.98, y: 8 }}
        transition={{ duration: MODAL_ANIM_MS / 1000, ease: [0.2, 0.8, 0.2, 1] }}
        style={{ willChange: 'transform, opacity' }}
        className="w-full max-w-4xl h-[min(90vh,860px)] bg-white dark:bg-neutral-950 rounded-3xl border border-neutral-200 dark:border-neutral-800 shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Top Modal Header */}
        <div className="p-5 sm:p-6 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between gap-4 bg-neutral-50/70 dark:bg-neutral-900/50">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-neutral-900 dark:bg-white text-white dark:text-neutral-950 flex items-center justify-center font-black shadow-xs">
              <Terminal className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-lg sm:text-xl font-bold tracking-tight text-neutral-900 dark:text-white">
                  {seasonLabel} · Quests &amp; Campaign
                </h2>
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-neutral-200/70 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300">
                  {userXp} XP
                </span>
              </div>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                {!campaign
                  ? 'GoQuests auto-grader. No campaign is running right now.'
                  : isCampaignUnlocked
                  ? `GoQuests auto-grader and ${campaign.title}`
                  : `Complete technical quests to reach ${minXp} XP and unlock the campaign`}
              </p>
            </div>
          </div>

          <button aria-label="Close"
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl bg-neutral-200/70 dark:bg-neutral-800 hover:bg-neutral-300 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-300 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="px-5 sm:px-6 pt-3 border-b border-neutral-200 dark:border-neutral-800 flex items-center gap-2 overflow-x-auto bg-neutral-50/40 dark:bg-neutral-900/30">
          {(campaign ? [
            { id: 'quests' as CampaignHubTab, label: 'Quests', icon: Terminal },
            {
              id: 'tracker' as CampaignHubTab,
              label: 'Campaign Brief',
              icon: isCampaignUnlocked ? Target : Lock,
            },
            {
              id: 'upload' as CampaignHubTab,
              label: 'Submit Entry',
              icon: isCampaignUnlocked ? Palette : Lock,
            },
            {
              id: 'submissions' as CampaignHubTab,
              label: isCampaignUnlocked ? `Submissions (${submissions.length})` : 'Submissions',
              icon: isCampaignUnlocked ? Trophy : Lock,
            },
          ] : [
            // No campaign running: one "Campaign" tab instead of three tabs that all say so.
            { id: 'quests' as CampaignHubTab, label: 'Quests', icon: Terminal },
            { id: 'tracker' as CampaignHubTab, label: 'Campaign', icon: Trophy },
          ]).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id || (!campaign && tab.id === 'tracker' && activeTab !== 'quests');
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-4 py-2.5 text-xs sm:text-sm font-semibold border-b-2 transition flex items-center gap-2 whitespace-nowrap cursor-pointer ${
                  active
                    ? 'border-neutral-900 dark:border-white text-neutral-900 dark:text-white'
                    : 'border-transparent text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-6">
          {/* ─────────────────────────────────────────────────────────────────
              TAB 1: GOQUESTS & AUTOMATED GITHUB CHECKER
             ───────────────────────────────────────────────────────────────── */}
          {activeTab === 'quests' && (
            <div className="space-y-8">
              {/* GitHub Connection Banner if not connected */}
              {!isForgeConnected && (
                <div className="p-4 rounded-2xl bg-neutral-900 text-white border border-neutral-800 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-white/10 flex items-center justify-center text-emerald-400 shrink-0">
                      <Github className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="text-sm font-bold">Connect GitHub to Enable the Auto-Grader</div>
                      <div className="text-xs text-neutral-400">
                        Our server inspects your public <code className="text-amber-300">GoQuests</code> repository to grade your scripts and award XP.
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleConnectGitHub}
                    disabled={connectingGitHub}
                    className="px-4 py-2.5 rounded-xl bg-white text-neutral-950 font-bold text-xs hover:bg-neutral-200 transition flex items-center gap-2 shrink-0 cursor-pointer"
                  >
                    {connectingGitHub ? <Loader2 className="w-4 h-4 animate-spin" /> : <Github className="w-4 h-4" />}
                    Connect GitHub
                  </button>
                </div>
              )}

              {/* Active Technical Quest Chain */}
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-base sm:text-lg font-extrabold text-neutral-900 dark:text-white flex items-center gap-2">
                      <Terminal className="w-5 h-5 text-amber-500" />
                      Active Technical Quest Chain
                    </h3>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400">
                      Main quests are graded live against your <code className="font-mono font-bold">GoQuests</code> repository; side quests check your GitHub activity.
                    </p>
                  </div>
                  <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-3 py-1 rounded-full border border-emerald-500/20">
                    {ACTIVE_QUESTS.filter((q) => completedQuests.includes(q.id)).length} / {ACTIVE_QUESTS.length} Completed
                  </span>
                </div>

                {ACTIVE_QUESTS.map((quest) => {
                  const isCompleted = completedQuests.includes(quest.id);
                  const isLocked =
                    quest.prerequisiteQuestId !== null &&
                    !completedQuests.includes(quest.prerequisiteQuestId);
                  const checkOutput = questCheckOutputs[quest.id];
                  const isChecking = checkingQuestId === quest.id;

                  if (isLocked) {
                    // Fog of War Locked Card
                    return (
                      <div
                        key={quest.id}
                        className="p-6 rounded-2xl bg-neutral-950 text-white border border-neutral-800 relative overflow-hidden"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                          <div className="space-y-2 max-w-xl">
                            <div className="flex items-center gap-2">
                              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-amber-500/20 text-amber-300 border border-amber-500/40 flex items-center gap-1">
                                <Lock className="w-3 h-3" /> {quest.numberLabel} • Fog of War
                              </span>
                              <span className="text-xs font-bold text-emerald-400">
                                +{quest.xpReward} XP
                              </span>
                            </div>
                            <h4 className="text-lg font-extrabold text-white">{quest.title}</h4>
                            <p className="text-xs text-neutral-400 leading-relaxed">
                              {quest.fogOfWarTeaser}
                            </p>
                          </div>
                          <div className="px-4 py-2.5 rounded-xl bg-white/5 border border-white/10 text-xs font-bold text-neutral-400 flex items-center gap-2 shrink-0">
                            <Lock className="w-4 h-4 text-amber-400" />
                            Pass Quest 01 to Unlock
                          </div>
                        </div>
                      </div>
                    );
                  }

                  // Unlocked Quest Card
                  return (
                    <div
                      key={quest.id}
                      className={`p-5 sm:p-6 rounded-2xl border transition space-y-5 ${
                        isCompleted
                          ? 'bg-emerald-50/40 dark:bg-emerald-950/20 border-emerald-300 dark:border-emerald-800/70'
                          : 'bg-white dark:bg-neutral-900 border-neutral-200 dark:border-neutral-800 shadow-xs'
                      }`}
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-neutral-900 dark:bg-white text-white dark:text-neutral-950">
                              {quest.numberLabel}
                            </span>
                            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                              +{quest.xpReward} XP
                            </span>
                            {quest.kind === 'github' && quest.actionUrl ? (
                              <a
                                href={quest.actionUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-[11px] font-semibold text-neutral-700 dark:text-neutral-200 underline underline-offset-2"
                              >
                                <Github className="w-3 h-3" /> Open {quest.targetRepoName}
                              </a>
                            ) : (
                              <span className="text-[11px] font-mono text-neutral-500 dark:text-neutral-400">
                                Repo: <strong>{quest.targetRepoName}</strong>
                              </span>
                            )}
                            {isCompleted && (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-extrabold bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                                <CheckCircle2 className="w-3.5 h-3.5" /> Completed
                              </span>
                            )}
                          </div>
                          <h4 className="text-lg font-extrabold text-neutral-900 dark:text-white">
                            {quest.title}
                          </h4>
                          <p className="text-xs text-neutral-600 dark:text-neutral-400 leading-relaxed">
                            {quest.overview}
                          </p>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleRunChecker(quest.id)}
                          disabled={isChecking}
                          className="px-4 py-2.5 rounded-xl bg-neutral-950 hover:bg-neutral-800 dark:bg-white dark:hover:bg-neutral-200 text-white dark:text-neutral-950 font-extrabold text-xs transition flex items-center justify-center gap-2 shrink-0 cursor-pointer shadow-sm disabled:opacity-60"
                        >
                          {isChecking ? (
                            <>
                              <Loader2 className="w-4 h-4 animate-spin" />
                              Checking GitHub...
                            </>
                          ) : (
                            <>
                              <Play className="w-3.5 h-3.5 fill-current" />
                              {isCompleted ? 'Re-Run Checker' : 'Run Checker'}
                            </>
                          )}
                        </button>
                      </div>

                      {/* Curated Learning Resources */}
                      {quest.learningResources && quest.learningResources.length > 0 && (
                        <div className="p-3.5 rounded-xl bg-neutral-50 dark:bg-neutral-950 border border-neutral-200/80 dark:border-neutral-800 space-y-2">
                          <div className="text-[11px] font-extrabold uppercase tracking-wider text-neutral-500 dark:text-neutral-400 flex items-center gap-1.5">
                            <BookOpen className="w-3.5 h-3.5 text-amber-500" />
                            Recommended Study Materials (Read Before Coding)
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {quest.learningResources.map((res) => (
                              <a
                                key={res.url}
                                href={res.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="p-2.5 rounded-lg bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 hover:border-amber-500/50 transition flex items-center justify-between gap-2 group"
                              >
                                <div className="min-w-0">
                                  <div className="text-xs font-bold text-neutral-900 dark:text-white truncate group-hover:text-amber-600 dark:group-hover:text-amber-400">
                                    {res.title}
                                  </div>
                                  <div className="text-[10px] text-neutral-500">{res.tag}</div>
                                </div>
                                <ExternalLink className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
                              </a>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Tasks List */}
                      <div className="space-y-2.5">
                        {quest.tasks.map((task) => {
                          const taskResult = checkOutput?.results.find((r) => r.taskId === task.id);
                          return (
                            <div
                              key={task.id}
                              className="p-3.5 rounded-xl bg-neutral-50/80 dark:bg-neutral-950/70 border border-neutral-200/80 dark:border-neutral-800 space-y-2"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                  <span className="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded bg-neutral-200 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300">
                                    {task.number}
                                  </span>
                                  <span className="text-xs font-bold text-neutral-900 dark:text-white">
                                    {task.title}
                                  </span>
                                </div>
                                <code className="text-[11px] font-mono px-2 py-0.5 rounded bg-neutral-900 text-amber-300">
                                  {task.filePath}
                                </code>
                              </div>
                              <p className="text-xs text-neutral-600 dark:text-neutral-400 leading-relaxed">
                                {task.instructions}
                              </p>

                              {taskResult && (
                                <div
                                  className={`p-2.5 rounded-lg text-xs font-mono flex items-start gap-2 ${
                                    taskResult.passed
                                      ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30'
                                      : 'bg-red-500/10 text-red-700 dark:text-red-300 border border-red-500/30'
                                  }`}
                                >
                                  {taskResult.passed ? (
                                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-500" />
                                  ) : (
                                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-500" />
                                  )}
                                  <span>{taskResult.reason}</span>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Starter Platform Checklist (No Deadline) */}
              <div className="space-y-3 pt-4 border-t border-neutral-200 dark:border-neutral-800">
                <div>
                  <h3 className="text-sm font-extrabold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                    Starter Platform Checklist (Always Open)
                  </h3>
                  <p className="text-xs text-neutral-500">
                    General GoBoard milestones you can complete at your own pace.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="p-4 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50/50 dark:bg-neutral-900/50 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <Github className="w-5 h-5 text-neutral-700 dark:text-neutral-300" />
                      <div>
                        <div className="text-xs font-bold text-neutral-900 dark:text-white">Connect Your Forge</div>
                        <div className="text-[11px] text-neutral-500">Link your GitHub account</div>
                      </div>
                    </div>
                    {isForgeConnected ? (
                      <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400">✓ Linked</span>
                    ) : (
                      <button
                        type="button"
                        onClick={handleConnectGitHub}
                        className="px-3 py-1.5 rounded-lg bg-neutral-900 dark:bg-white text-white dark:text-neutral-950 text-xs font-bold cursor-pointer"
                      >
                        Connect
                      </button>
                    )}
                  </div>

                  <div className="p-4 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50/50 dark:bg-neutral-900/50 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <Rocket className="w-5 h-5 text-amber-500" />
                      <div>
                        <div className="text-xs font-bold text-neutral-900 dark:text-white">First Ship (+150 XP)</div>
                        <div className="text-[11px] text-neutral-500">Submit your first project</div>
                      </div>
                    </div>
                    {isFirstShipDone ? (
                      <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400">✓ Shipped</span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          if (onOpenSubmitModal) onOpenSubmitModal();
                        }}
                        className="px-3 py-1.5 rounded-lg bg-amber-500 text-neutral-950 text-xs font-bold cursor-pointer"
                      >
                        Ship
                      </button>
                    )}
                  </div>

                  <div className="p-4 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50/50 dark:bg-neutral-900/50 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <Compass className="w-5 h-5 text-blue-500" />
                      <div>
                        <div className="text-xs font-bold text-neutral-900 dark:text-white">Campus Scout</div>
                        <div className="text-[11px] text-neutral-500">Upvote 3 student projects ({scoutCount}/3)</div>
                      </div>
                    </div>
                    <span className="text-xs font-bold text-neutral-500">
                      {isCampusScoutDone ? '✓ Done' : `${scoutCount}/3`}
                    </span>
                  </div>

                  <div className="p-4 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50/50 dark:bg-neutral-900/50 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <GitPullRequest className="w-5 h-5 text-purple-500" />
                      <div>
                        <div className="text-xs font-bold text-neutral-900 dark:text-white">Open Source Pioneer</div>
                        <div className="text-[11px] text-neutral-500">Mark a project Open to PRs</div>
                      </div>
                    </div>
                    <span className="text-xs font-bold text-neutral-500">
                      {isOpenSourcePioneerDone ? '✓ Active' : 'Pending'}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ─────────────────────────────────────────────────────────────────
              CAMPAIGN TABS: brief, entry form and showcase
             ───────────────────────────────────────────────────────────────── */}
          {activeTab !== 'quests' && !campaign && (
            <div className="p-10 text-center rounded-2xl border border-dashed border-neutral-200 dark:border-neutral-800 space-y-2 max-w-xl mx-auto">
              <Trophy className="w-8 h-8 text-neutral-400 mx-auto" />
              <div className="text-sm font-bold text-neutral-800 dark:text-neutral-200">No campaign running right now</div>
              <p className="text-xs text-neutral-500">
                Keep earning XP with quests. The next campaign will show up here as soon as it's announced.
              </p>
            </div>
          )}

          {activeTab === 'tracker' && campaign && (
            <div>
              {!isCampaignUnlocked ? (
                renderLockedCampaignVault()
              ) : (
                <div className="space-y-6">
                  <div className="p-6 rounded-2xl bg-gradient-to-br from-neutral-900 via-neutral-900 to-neutral-950 text-white border border-neutral-800 space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/20 text-emerald-300 text-xs font-bold border border-emerald-500/30">
                        <Unlock className="w-3.5 h-3.5" /> {seasonLabel} · {phase ? PHASE_LABEL[phase] : ''}
                      </span>
                      <CampaignCountdown campaign={campaign} className="text-xs font-semibold text-neutral-300" />
                    </div>
                    <h3 className="text-2xl font-extrabold">{campaign.title}</h3>
                    {campaign.tagline && (
                      <p className="text-xs sm:text-sm text-neutral-300 leading-relaxed">{campaign.tagline}</p>
                    )}
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
                    <div className="md:col-span-3 p-5 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900">
                      {campaign.briefMarkdown.trim() ? (
                        <SimpleMarkdown source={campaign.briefMarkdown} />
                      ) : (
                        <p className="text-sm text-neutral-500">The full brief is coming soon.</p>
                      )}
                    </div>

                    <div className="md:col-span-2 space-y-4">
                      {campaign.rubric.length > 0 && (
                        <div className="p-5 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 space-y-3">
                          <h4 className="text-sm font-extrabold text-neutral-900 dark:text-white flex items-center gap-2">
                            <Award className="w-4 h-4 text-emerald-500" />
                            {rubricTotal(campaign.rubric)}-Point Judging Rubric
                          </h4>
                          <div className="space-y-2 text-xs">
                            {campaign.rubric.map((r, i) => (
                              <div key={i} className="flex justify-between gap-3 p-2 rounded-lg bg-neutral-50 dark:bg-neutral-950">
                                <span className="font-semibold">{r.label}</span>
                                <span className="font-extrabold text-amber-600 shrink-0">{r.points} pts</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {campaign.rewards.length > 0 && (
                        <div className="p-5 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 space-y-3">
                          <h4 className="text-sm font-extrabold text-neutral-900 dark:text-white flex items-center gap-2">
                            <Trophy className="w-4 h-4 text-amber-500" />
                            Rewards
                          </h4>
                          <ul className="space-y-1.5 text-xs text-neutral-600 dark:text-neutral-400">
                            {campaign.rewards.map((r, i) => (
                              <li key={i}>• {r}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      <div className="p-4 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 text-xs text-neutral-600 dark:text-neutral-400 space-y-1">
                        <div className="flex items-center gap-2"><Users className="w-3.5 h-3.5" /> {campaign.teamMode === 'solo' ? 'Solo entries only' : 'Enter solo or as a duo'}</div>
                        {campaign.opensAt && <div className="flex items-center gap-2"><Clock className="w-3.5 h-3.5" /> Opens {new Date(campaign.opensAt).toLocaleString()}</div>}
                        {campaign.closesAt && <div className="flex items-center gap-2"><Clock className="w-3.5 h-3.5" /> Closes {new Date(campaign.closesAt).toLocaleString()}</div>}
                        {campaign.judgingEndsAt && <div className="flex items-center gap-2"><Trophy className="w-3.5 h-3.5" /> Winners by {new Date(campaign.judgingEndsAt).toLocaleDateString()}</div>}
                      </div>
                    </div>
                  </div>

                  <div className="flex justify-end">
                    {phase === 'open' ? (
                      <button
                        type="button"
                        onClick={() => setActiveTab('upload')}
                        className="px-5 py-2.5 rounded-xl bg-neutral-950 dark:bg-white text-white dark:text-neutral-950 font-extrabold text-xs sm:text-sm inline-flex items-center gap-2 cursor-pointer"
                      >
                        Proceed to Entry Form <ArrowRight className="w-4 h-4" />
                      </button>
                    ) : phase === 'closed' ? (
                      <button
                        type="button"
                        onClick={() => setActiveTab('submissions')}
                        className="px-5 py-2.5 rounded-xl bg-neutral-950 dark:bg-white text-white dark:text-neutral-950 font-extrabold text-xs sm:text-sm inline-flex items-center gap-2 cursor-pointer"
                      >
                        Ended. See winners <ArrowRight className="w-4 h-4" />
                      </button>
                    ) : null}
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'upload' && campaign && (
            <div>
              {!isCampaignUnlocked ? (
                renderLockedCampaignVault()
              ) : phase !== 'open' && !profile?.isAdmin ? (
                <div className="p-8 text-center rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 space-y-3 max-w-xl mx-auto">
                  <Lock className="w-6 h-6 text-neutral-400 mx-auto" />
                  <div className="text-sm font-bold text-neutral-900 dark:text-white">
                    {phase === 'upcoming'
                      ? 'Entries are not open yet'
                      : phase === 'judging'
                      ? 'Entries are closed. Judging is underway.'
                      : 'This campaign has ended'}
                  </div>
                  <CampaignCountdown campaign={campaign} className="text-xs text-neutral-500 justify-center" />
                  {phase === 'closed' && (
                    <div>
                      <button
                        type="button"
                        onClick={() => setActiveTab('submissions')}
                        className="mt-1 px-4 py-2 rounded-xl bg-neutral-900 dark:bg-white text-white dark:text-neutral-950 font-semibold text-xs cursor-pointer"
                      >
                        See winners
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <form onSubmit={handleSubmitCampaignDesign} className="space-y-5 max-w-2xl mx-auto">
                  <div>
                    <h3 className="text-lg font-extrabold text-neutral-900 dark:text-white">Enter {campaign.title}</h3>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400">
                      Create a public GitHub repository
                      {campaign.minReadmeWords > 0 ? (
                        <>
                          {' '}with your written pitch (at least {campaign.minReadmeWords} words in <code className="font-mono">README.md</code>)
                        </>
                      ) : null}{' '}
                      and add your {campaign.linkLabel}.
                    </p>
                    {phase !== 'open' && profile?.isAdmin && (
                      <p className="mt-2 text-[11px] font-semibold text-amber-600">
                        Admin: this campaign is not open ({phase ? PHASE_LABEL[phase] : ''}). Students can't submit right now.
                      </p>
                    )}
                  </div>

                  {formError && (
                    <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-300 text-xs flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>{formError}</span>
                    </div>
                  )}

                  {campaign.teamMode === 'solo_or_duo' && (
                    <div className="grid grid-cols-2 gap-3">
                      <button
                        type="button"
                        onClick={() => setTeamSize('solo')}
                        className={`p-3.5 rounded-xl border text-left transition cursor-pointer ${
                          teamSize === 'solo'
                            ? 'border-neutral-900 dark:border-white bg-neutral-900/5 dark:bg-white/10'
                            : 'border-neutral-200 dark:border-neutral-800'
                        }`}
                      >
                        <div className="text-xs font-extrabold text-neutral-900 dark:text-white">Solo</div>
                        <div className="text-[11px] text-neutral-500">Competing on your own</div>
                      </button>
                      <button
                        type="button"
                        onClick={() => setTeamSize('duo')}
                        className={`p-3.5 rounded-xl border text-left transition cursor-pointer ${
                          teamSize === 'duo'
                            ? 'border-neutral-900 dark:border-white bg-neutral-900/5 dark:bg-white/10'
                            : 'border-neutral-200 dark:border-neutral-800'
                        }`}
                      >
                        <div className="text-xs font-extrabold text-neutral-900 dark:text-white">Duo (max 2)</div>
                        <div className="text-[11px] text-neutral-500">With one campus partner</div>
                      </button>
                    </div>
                  )}

                  {campaign.teamMode === 'solo_or_duo' && teamSize === 'duo' && (
                    <div>
                      <label className="block text-xs font-bold text-neutral-700 dark:text-neutral-300 mb-1.5">
                        Partner’s GitHub @username or GoBoard display name
                      </label>
                      <input
                        type="text"
                        value={partnerUsername}
                        onChange={(e) => setPartnerUsername(e.target.value)}
                        placeholder="e.g. @chidi_ux"
                        className="w-full px-4 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-sm"
                      />
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-bold text-neutral-700 dark:text-neutral-300 mb-1.5">
                        Public GitHub repository URL
                      </label>
                      <input
                        type="url"
                        value={repoUrl}
                        onChange={(e) => {
                          setRepoUrl(e.target.value);
                          setRepoValidationInfo(null);
                        }}
                        placeholder="https://github.com/username/my-entry"
                        className="w-full px-4 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-neutral-700 dark:text-neutral-300 mb-1.5">
                        {campaign.linkLabel.charAt(0).toUpperCase() + campaign.linkLabel.slice(1)}
                      </label>
                      <input
                        type="url"
                        value={figmaUrl}
                        onChange={(e) => {
                          setFigmaUrl(e.target.value);
                          setRepoValidationInfo(null);
                        }}
                        placeholder="https://..."
                        className="w-full px-4 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-sm"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800">
                    <div className="text-xs text-neutral-600 dark:text-neutral-400">
                      {repoValidationInfo ? (
                        <span className="text-emerald-600 dark:text-emerald-400 font-bold">
                          ✓ Verified {repoValidationInfo.repoFullName} ({repoValidationInfo.wordCount} words in README.md)
                        </span>
                      ) : (
                        <span>
                          Check that your repo is public
                          {campaign.minReadmeWords > 0 ? ` and has a ${campaign.minReadmeWords}+ word README` : ''}.
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={handleValidateRepo}
                      disabled={validatingRepo}
                      className="px-3 py-1.5 rounded-lg bg-neutral-900 dark:bg-white text-white dark:text-neutral-950 text-xs font-bold shrink-0 cursor-pointer"
                    >
                      {validatingRepo ? 'Checking...' : 'Verify Repo'}
                    </button>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-neutral-700 dark:text-neutral-300 mb-1.5">
                      Short showcase summary (2–3 sentences)
                    </label>
                    <textarea
                      rows={3}
                      value={pitchSummary}
                      onChange={(e) => setPitchSummary(e.target.value)}
                      placeholder="What did you build or improve, and why does it matter?"
                      className="w-full px-4 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-sm"
                    />
                  </div>

                  <div className="p-4 rounded-xl bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-xs text-neutral-600 dark:text-neutral-400 flex items-start gap-3">
                    <Github className="w-5 h-5 text-neutral-500 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-semibold text-neutral-800 dark:text-neutral-200 mb-0.5">No image upload needed on GoBoard</div>
                      <p className="leading-relaxed">
                        Put screenshots, mockups and your rationale in your repository&apos;s <code className="font-mono font-bold">README.md</code> or behind your link.
                      </p>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={submittingDesign}
                    className="w-full py-3 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 text-white font-extrabold text-sm shadow-md hover:brightness-105 transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                  >
                    {submittingDesign ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Checking and submitting...
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-4 h-4" />
                        Submit Entry
                      </>
                    )}
                  </button>
                </form>
              )}
            </div>
          )}

          {activeTab === 'submissions' && campaign && (
            <div>
              {!isCampaignUnlocked ? (
                renderLockedCampaignVault()
              ) : (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-base sm:text-lg font-extrabold text-neutral-900 dark:text-white">
                        {phase === 'closed' ? `${campaign.title}: Results` : `${campaign.title} Showcase`}
                      </h3>
                      <p className="text-xs text-neutral-500">
                        {votingOpen
                          ? 'Upvote your favourite entries. Voting closes when entries close.'
                          : phase === 'judging'
                          ? 'Voting is closed while the entries are judged.'
                          : phase === 'closed'
                          ? 'This campaign has ended. Congratulations to the winners!'
                          : 'Voting opens when the campaign does.'}
                      </p>
                    </div>
                    <CampaignCountdown campaign={campaign} className="text-xs font-semibold text-neutral-600 dark:text-neutral-400" />
                  </div>

                  {phase === 'closed' && winners.length > 0 && (
                    <div className="p-4 rounded-2xl border border-amber-300/60 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800/60">
                      <div className="text-xs font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300 mb-1.5 flex items-center gap-1.5">
                        <Trophy className="w-3.5 h-3.5" /> {winners.length === 1 ? 'Winner' : 'Winners'}
                      </div>
                      <div className="text-sm font-semibold text-neutral-900 dark:text-white">
                        {winners
                          .map((w) => (w.teamSize === 'duo' && w.partnerUsername ? `${w.displayName} & @${w.partnerUsername}` : w.displayName))
                          .join(' · ')}
                      </div>
                    </div>
                  )}

                  {submissions.length === 0 ? (
                    <div className="p-10 text-center rounded-2xl border border-dashed border-neutral-200 dark:border-neutral-800 space-y-2">
                      <Palette className="w-8 h-8 text-neutral-400 mx-auto" />
                      <div className="text-sm font-bold text-neutral-800 dark:text-neutral-200">No entries in the showcase yet</div>
                      <p className="text-xs text-neutral-500">
                        {phase === 'open' ? 'Approved entries appear here. Be the first!' : 'Approved entries will appear here.'}
                      </p>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {submissions.map((sub) => {
                        const hasVoted = user ? (sub.votedUserIds || []).includes(user.uid) : false;
                        const teamLabel = sub.teamSize === 'duo' ? `Duo • +@${sub.partnerUsername}` : 'Solo Entry';
                        return (
                          <div
                            key={sub.id}
                            className={`rounded-2xl border bg-white dark:bg-neutral-900 overflow-hidden flex flex-col justify-between shadow-xs ${
                              sub.status === 'winner' ? 'border-amber-400' : 'border-neutral-200 dark:border-neutral-800'
                            }`}
                          >
                            <div>
                              <div className="px-4 pt-4 pb-1 flex items-center justify-between gap-2">
                                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300">
                                  {teamLabel}
                                </span>
                                {sub.status === 'winner' ? (
                                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase bg-amber-400 text-neutral-950 inline-flex items-center gap-1">
                                    <Trophy className="w-3 h-3" /> Winner
                                  </span>
                                ) : sub.status !== 'approved' ? (
                                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase bg-amber-500 text-neutral-950">
                                    {sub.status}
                                  </span>
                                ) : null}
                              </div>

                              <div className="p-4 space-y-2">
                                <div className="text-sm font-extrabold text-neutral-900 dark:text-white">
                                  {sub.displayName}
                                  {sub.teamSize === 'duo' && sub.partnerUsername ? ` & @${sub.partnerUsername}` : ''}
                                </div>
                                <p className="text-xs text-neutral-600 dark:text-neutral-400 line-clamp-3">{sub.pitchSummary}</p>
                              </div>
                            </div>

                            <div className="px-4 py-3 border-t border-neutral-100 dark:border-neutral-800 flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <a
                                  href={sub.figmaUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="px-2.5 py-1.5 rounded-lg bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 text-xs font-bold flex items-center gap-1"
                                >
                                  <ExternalLink className="w-3.5 h-3.5" />
                                  {sub.figmaUrl?.includes('figma.com')
                                    ? 'Figma'
                                    : sub.figmaUrl?.includes('drive.google.com') || sub.figmaUrl?.includes('docs.google.com')
                                    ? 'Google Drive'
                                    : 'Link'}
                                </a>
                                <a
                                  href={sub.repoUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="px-2.5 py-1.5 rounded-lg bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 text-xs font-bold flex items-center gap-1"
                                >
                                  <Github className="w-3.5 h-3.5" /> Repo
                                </a>
                              </div>

                              <button
                                type="button"
                                disabled={!votingOpen || votingId === sub.id || sub.status === 'pending'}
                                title={votingOpen ? undefined : 'Voting is closed'}
                                onClick={() => handleVoteSubmission(sub.id)}
                                className={`px-3 py-1.5 rounded-xl text-xs font-extrabold flex items-center gap-1.5 transition disabled:cursor-not-allowed ${
                                  votingOpen ? 'cursor-pointer' : 'opacity-70'
                                } ${
                                  hasVoted
                                    ? 'bg-amber-500 text-neutral-950'
                                    : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300'
                                }`}
                              >
                                <Heart className={`w-3.5 h-3.5 ${hasVoted ? 'fill-current' : ''}`} />
                                {sub.likes}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
};
