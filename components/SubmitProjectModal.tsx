import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { m as motion, AnimatePresence } from 'framer-motion';
import {
  X,
  Upload,
  Image as ImageIcon,
  Github,
  GitFork,
  Sparkles,
  Check,
  Search,
  ExternalLink,
  Loader2,
  RefreshCw,
  ChevronDown,
  CheckCircle2,
  AlertCircle,
  Star,
  Clock,
} from 'lucide-react';
import { Button } from './Button';
import { Category, Project, ProjectGitHubMeta, GitHubRepoSummary } from '../types';
import {
  uploadProjectImage,
  checkProjectAvailability,
  matchGitHubContributorsToUsers,
} from '../services/firestoreService';
import {
  fetchGitHubRepoMetadata,
  parseGitHubRepoUrl,
  sameGitHubRepo,
  fetchAllUserRepositories,
  fetchGitHubRepoReadmeSummary,
} from '../services/githubService';
import { useAuth } from '../contexts/AuthContext';
import { generateProjectSummary } from '../services/geminiService';
import { CONTRIBUTION_AREAS, ACADEMIC_LEVELS } from '../constants';
import { useEscapeKey } from '../utils/useEscapeKey';

interface SubmitProjectModalProps {
  onClose: () => void;
  onSubmit: (project: Omit<Project, 'id' | 'likes' | 'datePosted'>) => Promise<void> | void;
  /** Repo URLs of the student's own projects already on GoBoard (any status). */
  existingRepoUrls?: string[];
}

/** "https://github.com/Owner/Repo.git/" and "github.com/owner/repo" compare equal. */
function normalizeRepoUrl(url: string): string {
  return url
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/, '');
}

/** GitHub's generated social preview for a repo: a real cover instead of a random stock photo. */
function githubPreviewImage(repoUrl: string): string | null {
  const parsed = parseGitHubRepoUrl(repoUrl);
  return parsed ? `https://opengraph.githubassets.com/1/${parsed.owner}/${parsed.repo}` : null;
}

const REPO_CACHE_MS = 10 * 60 * 1000;
function readCachedRepos(username: string): GitHubRepoSummary[] | null {
  try {
    const raw = sessionStorage.getItem(`goboard_repos_${username.toLowerCase()}`);
    if (!raw) return null;
    const { at, repos } = JSON.parse(raw);
    return Date.now() - at < REPO_CACHE_MS && Array.isArray(repos) ? repos : null;
  } catch {
    return null;
  }
}
function writeCachedRepos(username: string, repos: GitHubRepoSummary[]) {
  try {
    sessionStorage.setItem(`goboard_repos_${username.toLowerCase()}`, JSON.stringify({ at: Date.now(), repos }));
  } catch {
    // storage full or disabled: just skip caching
  }
}

function normalizeUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export const SubmitProjectModal: React.FC<SubmitProjectModalProps> = ({ onClose, onSubmit, existingRepoUrls = [] }) => {
  const alreadyOnGoBoard = React.useMemo(
    () => new Set(existingRepoUrls.filter(Boolean).map(normalizeRepoUrl)),
    [existingRepoUrls]
  );
  useEscapeKey(onClose);
  const { profile } = useAuth();
  const [formData, setFormData] = useState({
    title: '',
    description: '',
    level: profile?.academicLevel || '',
    category: Category.WEB,
    techStack: '',
    demoUrl: '',
    repoUrl: '',
    websiteUrl: '',
    summary: '',
  });
  const [openToContributions, setOpenToContributions] = useState(false);
  const [contributionAreas, setContributionAreas] = useState<string[]>([]);
  const [contributionNeedsNote, setContributionNeedsNote] = useState('');
  const [importedGitHubMeta, setImportedGitHubMeta] = useState<ProjectGitHubMeta | null>(null);
  const [importingRepo, setImportingRepo] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [repoImportInput, setRepoImportInput] = useState('');

  // Live repository catalog state (fetches all 60+ user repos)
  const [userRepos, setUserRepos] = useState<GitHubRepoSummary[]>(profile?.githubProfile?.topRepos || []);
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [repoSearchQuery, setRepoSearchQuery] = useState('');
  const [isRepoSelectorOpen, setIsRepoSelectorOpen] = useState(false);

  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [titleError, setTitleError] = useState('');
  const [checkingTitle, setCheckingTitle] = useState(false);
  // Contributor UIDs matched when the repo was imported, so submit doesn't redo it.
  const [importedContributorUids, setImportedContributorUids] = useState<string[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // "Draft with AI": the server reads the linked repo's README and drafts the
  // description and the summary. It only runs when the student clicks the button,
  // and it never replaces a description typed while the draft was being written.
  const [aiDrafting, setAiDrafting] = useState(false);
  const [aiDrafted, setAiDrafted] = useState(false);
  const [aiDraftError, setAiDraftError] = useState<string | null>(null);
  // Set when a finished draft was discarded because the student kept typing.
  const [aiDraftKeptYours, setAiDraftKeptYours] = useState(false);
  // Counts edits made to the description, so a draft can tell whether any happened while it was being written.
  const descriptionEditsRef = useRef(0);
  // The form as it is right now, readable after an await (state in a closure goes stale).
  const latestFormRef = useRef(formData);
  useEffect(() => {
    latestFormRef.current = formData;
  }, [formData]);

  // Fetch full live repository catalog if user has connected GitHub
  useEffect(() => {
    const ghUser = profile?.githubProfile?.username || profile?.githubProfile?.displayUsername;
    if (!ghUser) return;

    const cached = readCachedRepos(ghUser);
    if (cached && cached.length > 0) {
      setUserRepos(cached);
      return;
    }

    setLoadingRepos(true);
    fetchAllUserRepositories(ghUser)
      .then((repos) => {
        if (repos.length > 0) {
          setUserRepos(repos);
          writeCachedRepos(ghUser, repos);
        }
      })
      .catch((err) => console.warn('Live repos fetch failed, using cached list:', err))
      .finally(() => setLoadingRepos(false));
  }, [profile?.githubProfile?.username, profile?.githubProfile?.displayUsername]);

  // Check the title once, shortly after the student stops typing.
  useEffect(() => {
    const title = formData.title.trim();
    if (title.length < 3) {
      setCheckingTitle(false);
      return;
    }
    let cancelled = false;
    setCheckingTitle(true);
    const timer = setTimeout(() => {
      checkProjectAvailability(title)
        .then((res) => {
          if (!cancelled && res.titleTaken) {
            setTitleError(res.message || 'A project with this name already exists. Please choose a different title.');
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setCheckingTitle(false);
        });
    }, 600);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [formData.title]);

  // Filtered repositories based on live search
  const filteredRepos = useMemo(() => {
    if (!repoSearchQuery.trim()) return userRepos;
    const q = repoSearchQuery.toLowerCase().trim();
    return userRepos.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        (r.language && r.language.toLowerCase().includes(q)) ||
        (r.description && r.description.toLowerCase().includes(q))
    );
  }, [userRepos, repoSearchQuery]);

  // Ask the server to draft a description + summary from the linked repo's README.
  // Best-effort: on any failure the student keeps what they have and can write it by hand.
  const draftWithAI = useCallback(async (repoUrl: string) => {
    const parsed = parseGitHubRepoUrl(repoUrl);
    if (!parsed) return;
    const editsWhenStarted = descriptionEditsRef.current;
    const repoWhenStarted = formData.repoUrl;
    setAiDrafting(true);
    setAiDraftError(null);
    setAiDraftKeptYours(false);
    try {
      const { description, summary } = await generateProjectSummary({
        repoFullName: `${parsed.owner}/${parsed.repo}`,
        title: formData.title,
        techStack: formData.techStack,
      });
      // The draft describes the repo that was linked when the button was clicked.
      // If the student changed the repo meanwhile, it says nothing about their project.
      if (!sameGitHubRepo(latestFormRef.current.repoUrl, repoWhenStarted)) return;
      // If they typed in the description while it was being written, their text wins.
      const descriptionUntouched = descriptionEditsRef.current === editsWhenStarted;
      setFormData((prev) => ({ ...prev, ...(descriptionUntouched && { description }), summary }));
      if (descriptionUntouched) setAiDrafted(true);
      else setAiDraftKeptYours(true);
    } catch (err: any) {
      console.warn('AI description draft failed:', err);
      setAiDraftError(err?.message || 'AI draft failed. You can write the description yourself.');
    } finally {
      setAiDrafting(false);
    }
  }, [formData.title, formData.techStack, formData.repoUrl]);

  const handleImportFromGitHub = async (repoUrlOrFullName: string) => {
    if (!repoUrlOrFullName.trim()) return;
    setImportError(null);
    setImportingRepo(true);
    try {
      const { repoSummary, meta } = await fetchGitHubRepoMetadata(repoUrlOrFullName);
      const [{ matchedContributors, contributorUids }, readmeResult] = await Promise.all([
        matchGitHubContributorsToUsers(meta.contributors),
        fetchGitHubRepoReadmeSummary(meta.owner, meta.repo).catch((readmeErr) => {
          console.warn('README fetch skipped:', readmeErr);
          return null;
        }),
      ]);
      const enrichedMeta: ProjectGitHubMeta = {
        ...meta,
        contributors: matchedContributors,
      };
      setImportedGitHubMeta(enrichedMeta);
      setImportedContributorUids(contributorUids);

      const techItems = Array.from(
        new Set([
          ...enrichedMeta.languages,
          ...(repoSummary.topics || []).slice(0, 4),
        ].filter(Boolean))
      );

      const prettyTitle = repoSummary.name
        .replace(/[-_]+/g, ' ')
        .replace(/\b\w/g, (c) => c.toUpperCase());

      // Extract README description & live deployed link (falling back to repo description/default)
      let readmeSummary: string | null = null;
      let deployedLink: string | null =
        repoSummary.homepage && repoSummary.homepage.startsWith('http')
          ? repoSummary.homepage
          : null;

      if (readmeResult?.description) {
        readmeSummary = readmeResult.description;
      }
      if (!deployedLink && readmeResult?.demoUrl) {
        deployedLink = readmeResult.demoUrl;
      }

      setFormData((prev) => ({
        ...prev,
        title: prev.title || prettyTitle,
        description:
          readmeSummary ||
          repoSummary.description ||
          `Open-source project repository ${repoSummary.fullName}`,
        techStack: techItems.length > 0 ? techItems.join(', ') : prev.techStack,
        repoUrl: repoSummary.htmlUrl,
        demoUrl: prev.demoUrl || deployedLink || '',
        websiteUrl: prev.websiteUrl || deployedLink || '',
        // A summary written for another repo must not be saved with this one.
        summary: sameGitHubRepo(prev.repoUrl, repoSummary.htmlUrl) ? prev.summary : '',
      }));
      setTitleError('');
      setIsRepoSelectorOpen(false);
      setAiDrafted(false);
      setAiDraftKeptYours(false);
    } catch (err: any) {
      console.error('GitHub import failed:', err);
      setImportError(err?.message || 'Could not import repository from GitHub.');
    } finally {
      setImportingRepo(false);
    }
  };

  const toggleContributionArea = (area: string) => {
    setContributionAreas((prev) =>
      prev.includes(area) ? prev.filter((a) => a !== area) : [...prev, area]
    );
  };

  const handleImageSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      alert('Image must be under 5MB');
      return;
    }
    setImageFile(file);
    const reader = new FileReader();
    reader.onloadend = () => setImagePreview(reader.result as string);
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTitleError('');
    setImportError(null);
    setSubmitError(null);

    // Validation
    if (!formData.title.trim()) {
      setTitleError('Project title is required.');
      setSubmitError('Please enter a project title.');
      return;
    }

    if (!formData.level) {
      setSubmitError('Please select your Academic Level (e.g. 300 Level).');
      return;
    }

    if (!formData.description.trim()) {
      setSubmitError('Please provide a short description for your project.');
      return;
    }

    if (!formData.techStack.trim()) {
      setSubmitError('Please list the technologies used (e.g. React, Node.js).');
      return;
    }

    // Enforce GitHub-First requirement
    if (!formData.repoUrl || !parseGitHubRepoUrl(formData.repoUrl)) {
      const msg = 'A valid GitHub repository is required to submit a project on GoBoard.';
      setImportError(msg);
      setSubmitError(msg);
      return;
    }

    setSubmitting(true);

    try {
      // The title was already checked while typing; createProject re-checks it
      // (from a short cache) so a stale result can't slip through.
      if (titleError) {
        setSubmitError(titleError);
        setSubmitting(false);
        return;
      }

      const repoUrl = formData.repoUrl.trim();
      const importedMatches =
        !!importedGitHubMeta && importedGitHubMeta.htmlUrl === repoUrl;

      // Cover upload and GitHub metadata don't depend on each other: run them together.
      const [uploadedImageUrl, github] = await Promise.all([
        imageFile
          ? uploadProjectImage(imageFile, `temp_${Date.now()}`, `cover_${imageFile.name}`).catch((uploadErr) => {
              console.warn('Image upload failed, using repo preview:', uploadErr);
              return null;
            })
          : Promise.resolve(null),
        importedMatches
          ? Promise.resolve({ meta: importedGitHubMeta, contributorUids: importedContributorUids })
          : fetchGitHubRepoMetadata(repoUrl)
              .then(async ({ meta }) => {
                const matched = await matchGitHubContributorsToUsers(meta.contributors);
                return {
                  meta: { ...meta, contributors: matched.matchedContributors } as ProjectGitHubMeta,
                  contributorUids: matched.contributorUids,
                };
              })
              .catch((ghErr) => {
                console.warn('GitHub metadata fetch during submit skipped:', ghErr);
                return { meta: null as ProjectGitHubMeta | null, contributorUids: [] as string[] };
              }),
      ]);

      const imageUrl = uploadedImageUrl || githubPreviewImage(repoUrl) || '';
      const finalGitHubMeta = github.meta;
      const contributorUids = github.contributorUids;

      const normalizedDemoUrl = normalizeUrl(formData.demoUrl);
      const normalizedWebsiteUrl = normalizeUrl(formData.websiteUrl);
      const { demoUrl: _rawDemoUrl, websiteUrl: _rawWebsiteUrl, summary: _rawSummary, ...restFormData } = formData;
      const trimmedSummary = formData.summary.trim();

      await onSubmit({
        ...restFormData,
        ...(normalizedDemoUrl ? { demoUrl: normalizedDemoUrl } : {}),
        ...(normalizedWebsiteUrl ? { websiteUrl: normalizedWebsiteUrl } : {}),
        displayName: profile?.displayName || 'Student',
        studentName: profile?.displayName || 'Student',
        authorPhotoURL: profile?.photoURL || null,
        techStack: formData.techStack.split(',').map(s => s.trim()).filter(Boolean),
        imageUrl,
        comments: [],
        screenshots: [],
        status: 'idea',
        updates: [],
        openToContributions,
        contributionAreas: openToContributions ? contributionAreas : [],
        contributionNeedsNote: openToContributions && contributionNeedsNote.trim() ? contributionNeedsNote.trim() : undefined,
        ...(finalGitHubMeta ? { githubMeta: finalGitHubMeta } : {}),
        ...(contributorUids.length > 0 ? { contributorUids } : {}),
        ...(trimmedSummary ? { summary: trimmedSummary } : {}),
      });

      onClose();
    } catch (err: any) {
      console.error('Submit failed:', err);
      const message = err?.message || 'Failed to submit project. Please try again.';
      if (/already exists/i.test(message)) setTitleError(message);
      setSubmitError(message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    if (e.target.name === 'description') {
      descriptionEditsRef.current += 1;
      setAiDrafted(false);
      setAiDraftKeptYours(false);
    }
    setFormData({ ...formData, [e.target.name]: e.target.value });
  };

  const inputStyles = "w-full px-3.5 py-2.5 border border-neutral-200 dark:border-neutral-700 rounded-xl focus:ring-2 focus:ring-gouni-primary/20 focus:border-gouni-primary/40 outline-none text-sm transition bg-white dark:bg-neutral-800 text-neutral-900 dark:text-white placeholder:text-neutral-400 dark:placeholder:text-neutral-500";

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2 }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40"
      onClick={onClose}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.95, y: 14 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 14 }}
        transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
        className="relative bg-white dark:bg-neutral-900 rounded-2xl shadow-float w-full max-w-lg max-h-[88vh] overflow-y-auto border border-neutral-200/80 dark:border-neutral-800"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b border-neutral-100 dark:border-neutral-800">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-bold text-neutral-900 dark:text-white">Submit Project</h2>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-neutral-900 dark:bg-neutral-800 text-white">
                <Github className="w-3 h-3 text-emerald-400" /> GitHub Required
              </span>
            </div>
            <p className="text-[13px] text-neutral-400 dark:text-neutral-400 mt-0.5">Showcase your verified open-source software and invite student collaborators</p>
          </div>
          <motion.button aria-label="Close"
            whileHover={{ scale: 1.08 }}
            whileTap={{ scale: 0.92 }}
            onClick={onClose}
            className="p-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-800 rounded-lg transition-colors text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-200 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </motion.button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} noValidate className="p-6 space-y-5">
          {/* ── Step 1: GitHub Repository Selection (Mandatory) ── */}
          <div className="p-4 rounded-2xl bg-neutral-900 text-white space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold">
                <Github className="w-4 h-4 text-emerald-400" />
                Step 1: Choose GitHub Repository
              </div>
              {loadingRepos && (
                <span className="inline-flex items-center gap-1.5 text-[11px] text-neutral-400">
                  <Loader2 className="w-3 h-3 animate-spin text-emerald-400" /> Loading repos...
                </span>
              )}
            </div>

            {/* When already imported */}
            {importedGitHubMeta ? (
              <div className="p-3 bg-white/10 border border-emerald-500/30 rounded-xl space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span className="font-semibold text-xs text-white truncate">{importedGitHubMeta.fullName}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setImportedGitHubMeta(null);
                      setFormData(prev => ({ ...prev, repoUrl: '', summary: '' }));
                      setAiDrafted(false);
                      setAiDraftKeptYours(false);
                    }}
                    className="text-[11px] text-emerald-300 hover:text-emerald-200 underline shrink-0 cursor-pointer"
                  >
                    Change Repo
                  </button>
                </div>
                <div className="flex items-center gap-3 text-[11px] text-neutral-300">
                  {importedGitHubMeta.language && (
                    <span className="px-2 py-0.5 rounded-md bg-white/10 text-white font-medium">
                      {importedGitHubMeta.language}
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1">
                    <Star className="w-3 h-3 text-amber-400" /> {importedGitHubMeta.stars}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <GitFork className="w-3 h-3 text-neutral-400" /> {importedGitHubMeta.forks}
                  </span>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {/* Searchable live repo list if user has repos */}
                {userRepos.length > 0 ? (
                  <div className="space-y-2">
                    <div className="relative">
                      <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-neutral-400" />
                      <input
                        type="text"
                        value={repoSearchQuery}
                        onChange={(e) => setRepoSearchQuery(e.target.value)}
                        placeholder={`Search through ${userRepos.length} repositories...`}
                        className="w-full pl-9 pr-3 py-2 rounded-xl bg-white/10 border border-white/15 text-xs text-white placeholder:text-neutral-400 focus:outline-none focus:ring-1 focus:ring-emerald-400"
                      />
                    </div>

                    <div className="max-h-48 overflow-y-auto space-y-1 pr-1">
                      {filteredRepos.length > 0 ? (
                        filteredRepos.map((r) => (
                          <button
                            key={r.id}
                            type="button"
                            disabled={importingRepo}
                            onClick={() => handleImportFromGitHub(r.htmlUrl)}
                            className="w-full text-left p-2.5 rounded-xl bg-white/5 hover:bg-white/15 border border-white/5 hover:border-white/20 transition cursor-pointer group"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-white group-hover:text-emerald-300 transition-colors truncate">
                                {r.name}
                              </span>
                              <div className="flex items-center gap-1.5 text-[10px] text-neutral-400 shrink-0">
                                {alreadyOnGoBoard.has(normalizeRepoUrl(r.htmlUrl)) && (
                                  <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 font-semibold text-[9px] border border-amber-500/30">
                                    Already on GoBoard
                                  </span>
                                )}
                                {r.homepage && (
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-semibold text-[9px] flex items-center gap-1 border border-emerald-500/30">
                                    <ExternalLink className="w-2.5 h-2.5" /> Deployed
                                  </span>
                                )}
                                {r.language && (
                                  <span className="px-1.5 py-0.5 rounded bg-white/10 text-neutral-300 font-medium">
                                    {r.language}
                                  </span>
                                )}
                                <span className="inline-flex items-center gap-0.5">
                                  <Star className="w-2.5 h-2.5 text-amber-400" /> {r.stargazersCount}
                                </span>
                              </div>
                            </div>
                            {r.description && (
                              <p className="text-[11px] text-neutral-400 truncate mt-0.5">{r.description}</p>
                            )}
                          </button>
                        ))
                      ) : (
                        <div className="text-center py-4 text-xs text-neutral-400">
                          No repositories matching "{repoSearchQuery}"
                        </div>
                      )}
                    </div>
                  </div>
                ) : null}

                {/* Direct Paste URL input */}
                <div className="pt-2 border-t border-white/10 space-y-1.5">
                  <span className="text-[11px] text-neutral-400">Or paste any public GitHub repository URL:</span>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={repoImportInput}
                      onChange={(e) => setRepoImportInput(e.target.value)}
                      placeholder="https://github.com/owner/repo"
                      className="flex-grow px-3 py-2 rounded-xl bg-white/10 border border-white/15 text-xs text-white placeholder:text-neutral-400 focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={importingRepo || !repoImportInput.trim()}
                      onClick={() => handleImportFromGitHub(repoImportInput)}
                      className="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-neutral-950 font-bold text-xs transition-colors disabled:opacity-40 shrink-0 cursor-pointer"
                    >
                      {importingRepo ? 'Importing...' : 'Auto-Fill'}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {importError && (
              <div className="flex items-center gap-1.5 text-[11px] text-red-300 bg-red-950/40 p-2 rounded-lg border border-red-800/50">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{importError}</span>
              </div>
            )}
          </div>

          <div>
            <label className="block text-[13px] font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">Project Title</label>
            <input
              required
              name="title"
              value={formData.title}
              onChange={(e) => { handleChange(e); setTitleError(''); }}
              className={`${inputStyles} ${titleError ? 'border-red-400 focus:ring-red-200 focus:border-red-400' : ''}`}
              placeholder="e.g. Campus Navigator"
            />
            {titleError ? (
              <p className="text-[12px] text-red-600 dark:text-red-400 mt-1">{titleError}</p>
            ) : checkingTitle ? (
              <p className="text-[12px] text-neutral-400 mt-1 flex items-center gap-1">
                <Loader2 className="w-3 h-3 animate-spin" /> Checking name...
              </p>
            ) : null}
          </div>

          <div className="grid grid-cols-2 gap-4">
             <div>
              <label className="block text-[13px] font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">Level</label>
              <select
                required
                name="level"
                value={formData.level}
                onChange={handleChange}
                className={inputStyles}
              >
                <option value="">Select Level</option>
                {ACADEMIC_LEVELS.map((lvl) => (
                  <option key={lvl} value={lvl}>{lvl}</option>
                ))}
              </select>
            </div>
             <div>
              <label className="block text-[13px] font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">Category</label>
              <select
                name="category"
                value={formData.category}
                onChange={handleChange}
                className={inputStyles}
              >
                {Object.values(Category).map(c => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5 gap-3">
              <label htmlFor="project-description" className="block text-[13px] font-medium text-neutral-700 dark:text-neutral-300">Description</label>
              <button
                type="button"
                onClick={() => {
                  if (formData.description.trim() && !window.confirm('Replace your current description with an AI draft?')) return;
                  void draftWithAI(formData.repoUrl);
                }}
                disabled={aiDrafting || !parseGitHubRepoUrl(formData.repoUrl)}
                title={!parseGitHubRepoUrl(formData.repoUrl) ? 'Link a GitHub repo above first' : 'Draft a description from your README with AI'}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold text-violet-700 dark:text-violet-300 bg-violet-50 dark:bg-violet-500/10 border border-violet-200 dark:border-violet-800/60 hover:bg-violet-100 dark:hover:bg-violet-500/20 transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                {aiDrafting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" /> Drafting…
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5" /> {aiDrafted ? 'Redraft with AI' : 'Draft with AI'}
                  </>
                )}
              </button>
            </div>
            <textarea
              id="project-description"
              required
              name="description"
              value={formData.description}
              onChange={handleChange}
              rows={3}
              className={`${inputStyles} resize-none`}
              placeholder="Briefly describe what this project does and the problem it solves..."
            />
            {aiDrafted && !aiDrafting && (
              <p className="mt-1.5 flex items-center gap-1 text-[11px] text-violet-600 dark:text-violet-400">
                <Sparkles className="w-3 h-3" /> Drafted by AI from your repo — edit freely.
              </p>
            )}
            {aiDraftKeptYours && (
              <p className="mt-1.5 text-[11px] text-neutral-500 dark:text-neutral-400">
                You kept typing, so your description was left as you wrote it. The summary below was still drafted.
              </p>
            )}
            {aiDraftError && (
              <p className="mt-1.5 text-[11px] text-red-600 dark:text-red-400">{aiDraftError}</p>
            )}
          </div>

          <div>
            <label htmlFor="project-summary" className="block text-[13px] font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">
              Summary <span className="text-neutral-400 dark:text-neutral-500 font-normal">(optional)</span>
            </label>
            <textarea
              id="project-summary"
              name="summary"
              value={formData.summary}
              onChange={handleChange}
              rows={4}
              maxLength={2000}
              className={`${inputStyles} resize-y`}
              placeholder="A short paragraph for your project's page: the problem, your approach, and what you used to build it..."
            />
            <p className="mt-1 text-[11px] text-neutral-400 dark:text-neutral-500">
              Shown under Overview on your project&rsquo;s page. Draft with AI fills this in from your README — read it, change it, or clear it.
            </p>
          </div>

          <div>
            <label className="block text-[13px] font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">Tech Stack <span className="text-neutral-400 dark:text-neutral-500 font-normal">(comma separated)</span></label>
            <input
              required
              name="techStack"
              value={formData.techStack}
              onChange={handleChange}
              placeholder="React, Node.js, Python..."
              className={inputStyles}
            />
          </div>

          {/* The chosen repo is shown in the GitHub picker above, so no second read-only box here. */}
          <div>
            <label className="block text-[13px] font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">Live Demo URL <span className="text-neutral-400 dark:text-neutral-500 font-normal">(optional)</span></label>
            <input
              name="demoUrl"
              type="url"
              value={formData.demoUrl}
              onChange={handleChange}
              placeholder="https://my-app.vercel.app"
              className={inputStyles}
            />
          </div>

          {/* ── Open to Contributions (Open-Source Collaboration) ── */}
          <div className="p-4 rounded-2xl border border-emerald-200/80 dark:border-emerald-800/60 bg-emerald-50/40 dark:bg-emerald-950/20 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 flex items-center justify-center shrink-0">
                  <GitFork className="w-4 h-4" />
                </div>
                <div>
                  <div className="text-xs font-bold text-neutral-900 dark:text-white">
                    Open to Contributions (Pull Requests & Issues)
                  </div>
                  <div className="text-[11px] text-neutral-500 dark:text-neutral-400">
                    Let other students push PRs on GitHub & get auto-recognized as contributors
                  </div>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={openToContributions}
                onClick={() => setOpenToContributions(!openToContributions)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                  openToContributions ? 'bg-emerald-600' : 'bg-neutral-300 dark:bg-neutral-700'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-xs transition ${
                    openToContributions ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {openToContributions && (
              <div className="pt-2 border-t border-emerald-200/60 dark:border-emerald-800/60 space-y-3">
                <div>
                  <div className="text-[11px] font-semibold text-emerald-800 dark:text-emerald-300 mb-2">
                    What kind of contributions are welcome?
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {CONTRIBUTION_AREAS.map((area) => {
                      const selected = contributionAreas.includes(area);
                      return (
                        <button
                          key={area}
                          type="button"
                          onClick={() => toggleContributionArea(area)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition border ${
                            selected
                              ? 'bg-emerald-700 dark:bg-emerald-600 text-white border-emerald-700 dark:border-emerald-600'
                              : 'bg-white dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 border-neutral-200 dark:border-neutral-700 hover:border-emerald-300 dark:hover:border-emerald-600'
                          }`}
                        >
                          {area}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-emerald-800 dark:text-emerald-300 mb-1">
                    Specific task or help needed <span className="font-normal opacity-75">(optional)</span>
                  </label>
                  <input
                    type="text"
                    value={contributionNeedsNote}
                    onChange={(e) => setContributionNeedsNote(e.target.value)}
                    placeholder="e.g. Redesigning the dashboard in Tailwind, adding dark mode, or writing unit tests"
                    className="w-full px-3 py-1.5 rounded-lg border border-emerald-200 dark:border-emerald-800/80 bg-white dark:bg-neutral-900 text-xs text-neutral-800 dark:text-neutral-200 placeholder:text-neutral-400 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                  />
                </div>
              </div>
            )}
          </div>

          <div>
            <label className="block text-[13px] font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">Website URL <span className="text-neutral-400 dark:text-neutral-500 font-normal">(optional)</span></label>
            <input
              name="websiteUrl"
              type="url"
              value={formData.websiteUrl}
              onChange={handleChange}
              placeholder="https://example.com"
              className={inputStyles}
            />
          </div>

          {/* Image upload */}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={handleImageSelect}
          />
          {imagePreview ? (
            <div className="relative rounded-2xl overflow-hidden border border-neutral-200 dark:border-neutral-700">
              <img src={imagePreview || undefined} alt="Preview" className="w-full h-48 object-cover" />
              <button aria-label="Remove image"
                type="button"
                onClick={() => { setImageFile(null); setImagePreview(null); }}
                className="absolute top-2 right-2 p-1.5 bg-black/50 hover:bg-black/70 rounded-lg transition-colors cursor-pointer"
              >
                <X className="w-4 h-4 text-white" />
              </button>
              <div className="absolute bottom-2 left-2 flex items-center gap-1.5 px-2.5 py-1 bg-black/50 rounded-lg">
                <ImageIcon className="w-3 h-3 text-white" />
                <span className="text-[11px] text-white font-medium">{imageFile?.name}</span>
              </div>
            </div>
          ) : (
            <div
              onClick={() => fileInputRef.current?.click()}
              className="border-2 border-dashed border-neutral-200 dark:border-neutral-700 rounded-2xl p-8 flex flex-col items-center justify-center text-center bg-neutral-50/50 dark:bg-neutral-850/50 hover:bg-neutral-50 dark:hover:bg-neutral-800 hover:border-neutral-300 dark:hover:border-neutral-600 transition cursor-pointer"
            >
              <div className="w-10 h-10 bg-neutral-100 dark:bg-neutral-800 rounded-xl flex items-center justify-center mb-3">
                <Upload className="w-5 h-5 text-neutral-400 dark:text-neutral-500" />
              </div>
              <span className="text-[13px] font-medium text-neutral-600 dark:text-neutral-300">Upload Screenshot</span>
              <span className="text-[11px] text-neutral-400 dark:text-neutral-500 mt-1">PNG, JPG up to 5MB</span>
            </div>
          )}

          {submitError && (
            <div className="flex items-start gap-2.5 p-3.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-xs">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="flex-1 font-medium leading-relaxed">{submitError}</div>
            </div>
          )}

          <div className="pt-2">
            <Button type="submit" className="w-full rounded-xl" variant="primary" isLoading={submitting}>
              Submit for Review
            </Button>
          </div>
        </form>
      </motion.div>
    </motion.div>
  );
};

