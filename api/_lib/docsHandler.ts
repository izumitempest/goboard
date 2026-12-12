import { campaignFromData, campaignPhase, pickActiveCampaign, PUBLIC_CAMPAIGN_STATUSES } from '../../shared/campaigns.js';
import fs from 'fs';
import path from 'path';

// GET /api/docs, served by api/site.ts (vercel.json rewrites it there).

const CANONICAL_RANKS = [
  { rank: 'Freshman Coder', min: 0, max: 99, emoji: '🎓' },
  { rank: 'Rising Dev', min: 100, max: 299, emoji: '🚀' },
  { rank: 'Code Ninja', min: 300, max: 599, emoji: '🥷' },
  { rank: 'Campus Builder', min: 600, max: 999, emoji: '🏗️' },
  { rank: 'Campus Legend', min: 1000, max: 1999, emoji: '🌟' },
  { rank: 'Hall of Fame', min: 2000, max: null, emoji: '🏆' },
];

const CANONICAL_XP = {
  SUBMIT_PROJECT: 50,
  FIRST_PROJECT_BONUS: 100,
  PROJECT_APPROVED: 50,
  SUBMIT_WRITING: 50,
  WRITING_APPROVED: 50,
  RECEIVE_VOTE: 3,
  VOTE_MILESTONE_10: 25,
  VOTE_MILESTONE_50: 75,
  LEAVE_COMMENT: 3,
  RECEIVE_COMMENT: 5,
  LOGIN_STREAK: 10,
  GITHUB_CONNECT: 15,
  GITHUB_ACTIVE_DAY: 15,
  ONBOARDING_COMPLETE: 25,
  QUEST_1_BABY_STEPS: 25,
  QUEST_2_SHELL_BASICS: 50,
  QUEST_3_STARGAZER: 10,
  QUEST_4_WATCHER: 10,
  CAMPAIGN_SUBMISSION_APPROVED: 50,
};

const CANONICAL_QUESTS = [
  {
    id: 'quest_1_baby_steps',
    title: 'Baby Steps',
    xpReward: 25,
    targetRepoName: 'GoQuests',
    checkType: 'GitHub API automated inspection',
    requirements: [
      'Public original repository named GoQuests',
      'Root README.md of at least 15 characters containing the phrase "Baby Steps"',
    ],
  },
  {
    id: 'quest_2_shell_basics',
    title: '0x00. Shell Basics',
    xpReward: 50,
    targetRepoName: 'GoQuests',
    prerequisiteQuestId: 'quest_1_baby_steps',
    checkType: 'GitHub API automated inspection',
    requirements: [
      'Directory 0x00-shell_basics/ with descriptive README.md',
      '0-current_working_directory: 2-line Bash script (Line 1: #!/bin/bash, Line 2: pwd)',
      '1-listit: 2-line Bash script (Line 1: #!/bin/bash, Line 2: ls -la)',
      '2-gouni_lab: 2-line Bash script (Line 1: #!/bin/bash, Line 2: mkdir -p /tmp/gouni_lab && touch /tmp/gouni_lab/ready.txt)',
      'All scripts must be executable (chmod +x)',
    ],
  },
  {
    id: 'quest_3_stargazer',
    title: 'Stargazer (side quest)',
    xpReward: 10,
    targetRepoName: 'MajestyChibuikem/goboard',
    checkType: "GitHub API: the linked account's public starred repositories",
    requirements: ['Star https://github.com/MajestyChibuikem/goboard from the linked GitHub account'],
  },
  {
    id: 'quest_4_watcher',
    title: 'Watcher (side quest)',
    xpReward: 10,
    targetRepoName: 'MajestyChibuikem/goboard',
    checkType: "GitHub API: the linked account's public watched repositories",
    requirements: ['Watch https://github.com/MajestyChibuikem/goboard (All Activity) from the linked GitHub account'],
  },
];

/** The featured campaign from the admin editor, in a compact public shape (null if none). */
async function loadActiveCampaign() {
  try {
    const adminMod = await import('./admin.js');
    if (!adminMod.hasServiceAccountCredentials()) return null;
    const snap = await adminMod
      .getAdminDb()
      .collection('campaigns')
      .where('status', 'in', PUBLIC_CAMPAIGN_STATUSES)
      .get();
    const active = pickActiveCampaign(snap.docs.map((d: any) => campaignFromData(d.id, d.data())));
    if (!active) return null;
    return {
      id: active.id,
      seasonNumber: active.season,
      title: active.title,
      tagline: active.tagline,
      phase: campaignPhase(active),
      opensAt: active.opensAt || null,
      closesAt: active.closesAt || null,
      winnersBy: active.judgingEndsAt || null,
      unlockThresholdXp: active.minXp,
      teamSizesAllowed: active.teamMode === 'solo' ? ['solo'] : ['solo', 'duo'],
      readmeMinWords: active.minReadmeWords,
      rubric: active.rubric,
      rewards: active.rewards,
      brief: active.briefMarkdown,
    };
  } catch (err: any) {
    console.error('[docs] campaign lookup failed:', err?.message || err);
    return null;
  }
}

export default async function handler(req: any, res: any) {
  // Global CORS headers for AI agents and LLM crawlers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed. Use GET.' });
  }

  const format = (req.query?.format || '').toLowerCase();
  const acceptHeader = (req.headers?.accept || '').toLowerCase();
  const wantsMarkdown =
    format === 'markdown' ||
    format === 'text' ||
    format === 'txt' ||
    (!format && (acceptHeader.includes('text/markdown') || acceptHeader.includes('text/plain')));

  if (wantsMarkdown) {
    try {
      const candidates = [
        path.join(process.cwd(), 'public', 'llms-full.txt'),
        path.join(process.cwd(), 'dist', 'llms-full.txt'),
        path.join(__dirname, '..', '..', 'public', 'llms-full.txt'),
      ];

      for (const p of candidates) {
        if (fs.existsSync(p)) {
          const content = fs.readFileSync(p, 'utf-8');
          res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
          return res.status(200).send(content);
        }
      }
    } catch (err) {
      console.warn('Could not read llms-full.txt from disk:', err);
    }

    // Fallback markdown summary if file system read is restricted
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    return res.status(200).send(
      `# GoBoard Documentation (Agent Fallback)\n\n` +
      `Explore complete documentation at https://goboard-psi.vercel.app/docs or fetch https://goboard-psi.vercel.app/llms-full.txt directly.\n\n` +
      `## Ranks\n` +
      CANONICAL_RANKS.map((r) => `- ${r.rank} (${r.min}+ XP)`).join('\n') +
      `\n\n## Quests\n` +
      CANONICAL_QUESTS.map((q) => `- ${q.title} (+${q.xpReward} XP)`).join('\n')
    );
  }

  // Return structured machine-readable JSON representation
  return res.status(200).json({
    app: 'GoBoard',
    version: '2.4.0',
    university: 'Godfrey Okoye University (GoUni), Enugu, Nigeria',
    faculty: 'Faculty of Computing',
    description:
      'Verified student software showcase, learning curriculum, and developer network powered by GitHub and Cloud Firestore.',
    links: {
      site: 'https://goboard-psi.vercel.app',
      docs: 'https://goboard-psi.vercel.app/docs',
      llmsTxt: 'https://goboard-psi.vercel.app/llms.txt',
      llmsFullTxt: 'https://goboard-psi.vercel.app/llms-full.txt',
      repository: 'https://github.com/MajestyChibuikem/goboard',
    },
    ranks: CANONICAL_RANKS,
    xpRules: CANONICAL_XP,
    quests: CANONICAL_QUESTS,
    activeCampaign: await loadActiveCampaign(),
    endpoints: [
      { path: '/api/docs', method: 'GET', description: 'Machine-readable documentation (JSON or Markdown)' },
      { path: '/api/xp-event', method: 'POST', description: 'Server-authoritative idempotent XP event reporter' },
      { path: '/api/quest-check', method: 'POST', description: 'Automated GitHub test grader for Genesis Quests' },
      { path: '/api/insight', method: 'POST', description: 'AI project insight: returns the saved insight for { projectId }, or writes one for signed-in users (Groq; Gemini only when AI_PROVIDER=gemini). Also drafts descriptions with { action: "describe", repoFullName }' },
      { path: '/api/project-availability', method: 'POST', description: 'Unique project title and slug validation' },
      { path: '/api/track', method: 'POST', description: 'First-party, anonymous visit counter for /stats (daily totals only)' },
    ],
  });
}
