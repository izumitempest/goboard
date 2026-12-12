import {
  collection,
  collectionGroup,
  doc,
  getDocs,
  runTransaction,
  arrayUnion,
} from 'firebase/firestore';
import { auth, db } from './firebase';
import { GitHubProfileData } from '../types';
import type { QuestId } from '../shared/questsConfig';
import { XP_VALUES, XP_LIMITS } from '../shared/xpRules';

export type XpEventType =
  | 'PROJECT_SUBMITTED'
  | 'PROJECT_APPROVED'
  | 'VOTE_CAST'
  | 'COMMENT_POSTED'
  | 'WRITING_SUBMITTED'
  | 'WRITING_APPROVED'
  | 'WRITING_VOTE_CAST'
  | 'DAILY_LOGIN'
  | 'GITHUB_SYNC'
  | 'ONBOARDING_COMPLETED'
  | 'ONBOARDING_SKIPPED'
  | 'RECONCILE_XP'
  // No XP: shares the update / new stage in the project's Discord forum thread
  | 'PROJECT_UPDATE_POSTED'
  | 'PROJECT_STATUS_CHANGED';

export interface XpEventPayload {
  type: XpEventType;
  projectId?: string;
  updateId?: string;
  writingId?: string;
  targetType?: 'project' | 'writing';
  targetId?: string;
  commentId?: string;
  displayName?: string;
  department?: string;
  academicLevel?: string;
  interests?: string[];
  profile?: GitHubProfileData;
  accessToken?: string;
  githubUsername?: string;
  githubId?: string;
}

export interface XpEventResponse {
  success: boolean;
  awarded: number;
  newTotalXp?: number;
  newTotalSeasonXp?: number;
  streakDays?: number;
  reason?: string;
  error?: string;
  profile?: any;
  onboardingCompletedAt?: string;
}

// ─────────────────────────────────────────────────────────────
// Server-authoritative XP reporting
//
// XP is only ever granted by /api/xp-event and /api/quest-check. The browser never
// writes XP. Events that fail while offline or during a server outage are queued
// in localStorage and retried, because votes and comments are not reconciled later.
// ─────────────────────────────────────────────────────────────

const XP_QUEUE_KEY = 'goboard_xp_queue_v1';
const XP_QUEUE_MAX = 50;
const QUEUEABLE_EVENTS: ReadonlySet<XpEventType> = new Set<XpEventType>([
  'PROJECT_SUBMITTED',
  'VOTE_CAST',
  'COMMENT_POSTED',
  'WRITING_SUBMITTED',
  'WRITING_VOTE_CAST',
]);

interface QueuedXpEvent {
  uid: string;
  payload: XpEventPayload;
  queuedAt: number;
}

function readQueue(): QueuedXpEvent[] {
  try {
    const raw = localStorage.getItem(XP_QUEUE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeQueue(items: QueuedXpEvent[]): void {
  try {
    localStorage.setItem(XP_QUEUE_KEY, JSON.stringify(items.slice(-XP_QUEUE_MAX)));
  } catch {
    // Storage unavailable (private mode): the event is simply not retried.
  }
}

function enqueueXpEvent(uid: string, payload: XpEventPayload): void {
  if (!QUEUEABLE_EVENTS.has(payload.type)) return;
  const key = JSON.stringify(payload);
  const items = readQueue().filter((q) => !(q.uid === uid && JSON.stringify(q.payload) === key));
  items.push({ uid, payload, queuedAt: Date.now() });
  writeQueue(items);
}

type PostResult =
  | { kind: 'ok'; data: XpEventResponse }
  | { kind: 'retry'; error: string }
  | { kind: 'fail'; error: string };

async function postXpEvent(payload: XpEventPayload): Promise<PostResult> {
  const currentUser = auth.currentUser;
  if (!currentUser) return { kind: 'fail', error: 'NOT_AUTHENTICATED' };
  try {
    const idToken = await currentUser.getIdToken();
    const response = await fetch('/api/xp-event', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify(payload),
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok) return { kind: 'ok', data };
    const error = data?.error || `XP service error (${response.status})`;
    // 5xx and 429 are transient; 4xx means the event itself is not eligible.
    if (response.status >= 500 || response.status === 429) return { kind: 'retry', error };
    return { kind: 'fail', error };
  } catch (err: any) {
    return { kind: 'retry', error: err?.message || 'NETWORK_ERROR' };
  }
}

let flushing = false;

/** Retries queued XP events for the signed-in user. Safe to call often. */
export async function flushQueuedXpEvents(): Promise<void> {
  const currentUser = auth.currentUser;
  if (flushing || !currentUser) return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  flushing = true;
  try {
    const remaining: QueuedXpEvent[] = [];
    const weekAgo = Date.now() - 7 * 86400000;
    for (const item of readQueue()) {
      if (item.uid !== currentUser.uid) {
        remaining.push(item);
        continue;
      }
      if (item.queuedAt < weekAgo) continue;
      const result = await postXpEvent(item.payload);
      if (result.kind === 'retry') remaining.push(item);
    }
    writeQueue(remaining);
  } finally {
    flushing = false;
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    flushQueuedXpEvents().catch(() => {});
  });
}

/**
 * Reports an XP event to the server. Never grants XP locally.
 * Offline or transient failures are queued (for queueable events) and retried.
 */
export async function reportXpEvent(payload: XpEventPayload): Promise<XpEventResponse> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    return { success: false, awarded: 0, reason: 'NOT_AUTHENTICATED' };
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    enqueueXpEvent(currentUser.uid, payload);
    return { success: false, awarded: 0, reason: 'QUEUED_OFFLINE' };
  }

  const result = await postXpEvent(payload);
  if (result.kind === 'ok') {
    const data = result.data;
    flushQueuedXpEvents().catch(() => {});
    return {
      success: !!data.success,
      awarded: data.awarded || 0,
      newTotalXp: data.newTotalXp,
      newTotalSeasonXp: data.newTotalSeasonXp,
      streakDays: data.streakDays,
      reason: data.reason,
      profile: data.profile,
      onboardingCompletedAt: data.onboardingCompletedAt,
    };
  }

  if (result.kind === 'retry') {
    console.warn(`XP event ${payload.type} will be retried:`, result.error);
    enqueueXpEvent(currentUser.uid, payload);
    return { success: false, awarded: 0, reason: 'QUEUED_RETRY', error: result.error };
  }

  return { success: false, awarded: 0, error: result.error };
}

/**
 * Asks the server to credit any XP the user earned but never received
 * (onboarding, verified GitHub connection, project and writing submissions/approvals).
 */
export async function reconcileMissingUserXp(uid: string): Promise<number> {
  const currentUser = auth.currentUser;
  if (!currentUser || currentUser.uid !== uid) return 0;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return 0;

  const res = await reportXpEvent({ type: 'RECONCILE_XP' });
  const total = res.awarded || 0;
  if (total > 0) {
    console.log(`[XP] Reconciled and credited ${total} missing XP.`);
  }
  return total;
}

async function postQuestCheck(body: Record<string, unknown>, forceRefreshToken = false) {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('Please sign in first.');
  }
  const idToken = await currentUser.getIdToken(forceRefreshToken);
  const response = await fetch('/api/quest-check', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

export async function runQuestChecker(questId: QuestId) {
  if (!auth.currentUser) {
    throw new Error('Please sign in to run the Quest Checker.');
  }
  // Force a fresh token so a just-linked GitHub account is visible to the grader
  const { response, data } = await postQuestCheck({ action: 'check_quest', questId }, true);
  if (!response.ok || data.success === false) {
    throw new Error(data.error || `Quest check failed (${response.status})`);
  }
  return data;
}

export async function validateCampaignRepo(campaignId: string, repoUrl: string, figmaUrl: string) {
  const { response, data } = await postQuestCheck({
    action: 'validate_campaign_repo',
    campaignId,
    repoUrl,
    figmaUrl,
  });
  if (!response.ok || data.success === false) {
    throw new Error(data.error || 'Repository validation failed.');
  }
  return data as {
    success: boolean;
    valid: boolean;
    wordCount: number;
    repoFullName: string;
    repoHtmlUrl: string;
  };
}

/** Posts a campaign's new status to Discord (admins only; each phase once). Never throws. */
export async function announceCampaignOnServer(campaignId: string): Promise<void> {
  try {
    await postQuestCheck({ action: 'announce_campaign', campaignId });
  } catch (err) {
    console.warn('Campaign announcement failed:', err);
  }
}

export async function approveCampaignSubmissionOnServer(submissionId: string) {
  const { response, data } = await postQuestCheck({
    action: 'approve_campaign_submission',
    submissionId,
  });
  if (!response.ok || data.success === false) {
    throw new Error(data.error || 'Failed to approve campaign submission.');
  }
  return data as { success: boolean; awarded: number };
}

// ─────────────────────────────────────────────────────────────
// Admin XP History & Audit Engine
// ─────────────────────────────────────────────────────────────

export type AdminXpEventCategory =
  | 'ONBOARDING'
  | 'GITHUB'
  | 'FIRST_PROJECT'
  | 'PROJECT_SUBMIT'
  | 'PROJECT_APPROVE'
  | 'WRITING_SUBMIT'
  | 'WRITING_APPROVE'
  | 'QUEST'
  | 'STREAK'
  | 'ENGAGEMENT';

export interface AdminXpHistoryEvent {
  id: string;
  userId: string;
  userDisplayName: string;
  userEmail: string;
  userPhotoURL: string | null;
  department: string;
  academicLevel: string;
  amount: number;
  category: AdminXpEventCategory;
  title: string;
  detail: string;
  timestamp: string;
  status: 'credited' | 'uncredited';
}

export interface AdminUserXpAudit {
  uid: string;
  displayName: string;
  email: string;
  photoURL: string | null;
  department: string;
  academicLevel: string;
  currentXp: number;
  seasonXp: number;
  expectedMilestoneXp: number;
  uncreditedXp: number;
  events: AdminXpHistoryEvent[];
}

function normalizeTimestampToIso(val: any, fallbackIso?: string): string {
  if (!val) return fallbackIso || new Date().toISOString();
  if (typeof val === 'string') {
    const parsed = new Date(val);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
    return fallbackIso || new Date().toISOString();
  }
  if (typeof val?.toDate === 'function') {
    try {
      return val.toDate().toISOString();
    } catch {
      return fallbackIso || new Date().toISOString();
    }
  }
  if (typeof val?.seconds === 'number') {
    return new Date(val.seconds * 1000).toISOString();
  }
  return fallbackIso || new Date().toISOString();
}

export async function fetchAdminXpHistoryAudit(): Promise<{
  users: AdminUserXpAudit[];
  allEvents: AdminXpHistoryEvent[];
}> {
  const [usersSnap, projectsSnap, writingsSnap, privateSnap] = await Promise.all([
    getDocs(collection(db, 'users')),
    getDocs(collection(db, 'projects')),
    getDocs(collection(db, 'writings')).catch(() => null),
    getDocs(collectionGroup(db, 'private')).catch(() => null),
  ]);

  // Emails live in users/{uid}/private/details (admin-readable only)
  const emailByUid = new Map<string, string>();
  privateSnap?.docs.forEach((d) => {
    const uid = d.ref.parent.parent?.id;
    const email = d.data()?.email;
    if (uid && d.id === 'details' && typeof email === 'string') emailByUid.set(uid, email);
  });

  const projectsByAuthor = new Map<string, Array<{ id: string; data: Record<string, any> }>>();
  const projectsById = new Map<string, { id: string; data: Record<string, any> }>();

  projectsSnap.docs.forEach((d) => {
    const data = d.data() || {};
    const entry = { id: d.id, data };
    projectsById.set(d.id, entry);
    if (data.authorUid) {
      const list = projectsByAuthor.get(data.authorUid) || [];
      list.push(entry);
      projectsByAuthor.set(data.authorUid, list);
    }
  });

  const writingsByAuthor = new Map<string, Array<{ id: string; data: Record<string, any> }>>();
  const writingsById = new Map<string, { id: string; data: Record<string, any> }>();

  if (writingsSnap) {
    writingsSnap.docs.forEach((d) => {
      const data = d.data() || {};
      const entry = { id: d.id, data };
      writingsById.set(d.id, entry);
      if (data.authorUid) {
        const list = writingsByAuthor.get(data.authorUid) || [];
        list.push(entry);
        writingsByAuthor.set(data.authorUid, list);
      }
    });
  }

  const usersAudit: AdminUserXpAudit[] = [];
  const allEvents: AdminXpHistoryEvent[] = [];

  for (const userDoc of usersSnap.docs) {
    const uid = userDoc.id;
    const u = userDoc.data() || {};
    const displayName = u.displayName || 'Student';
    const email = emailByUid.get(uid) || u.email || '';
    const photoURL = u.photoURL || null;
    const department = u.department || '';
    const academicLevel = u.academicLevel || '';
    const joinedIso = normalizeTimestampToIso(u.joinedAt, '2026-10-01T00:00:00.000Z');

    const existingLedgerIds = new Set<string>(
      Array.isArray(u.xpLedgerIds) ? u.xpLedgerIds : []
    );
    const historyMap = new Map<string, { amount?: number; createdAt?: string }>();
    if (Array.isArray(u.xpHistory)) {
      for (const h of u.xpHistory) {
        if (h && typeof h.id === 'string') {
          historyMap.set(h.id, h);
          existingLedgerIds.add(h.id);
        }
      }
    }

    const handledIds = new Set<string>();
    const userEvents: AdminXpHistoryEvent[] = [];

    const addEvent = (params: {
      id: string;
      amount: number;
      category: AdminXpEventCategory;
      title: string;
      detail: string;
      defaultTimestamp: string;
      isCredited: boolean;
    }) => {
      handledIds.add(params.id);
      const hist = historyMap.get(params.id);
      const ev: AdminXpHistoryEvent = {
        id: params.id,
        userId: uid,
        userDisplayName: displayName,
        userEmail: email,
        userPhotoURL: photoURL,
        department,
        academicLevel,
        amount: params.amount,
        category: params.category,
        title: params.title,
        detail: params.detail,
        timestamp: hist?.createdAt
          ? normalizeTimestampToIso(hist.createdAt, params.defaultTimestamp)
          : params.defaultTimestamp,
        status: params.isCredited ? 'credited' : 'uncredited',
      };
      userEvents.push(ev);
      allEvents.push(ev);
    };

    // 1. Onboarding (+25 XP)
    const onboardingId = `onboarding_${uid}`;
    const hasCompletedOnboarding = Boolean(
      u.onboardingCompletedAt || (u.department && u.academicLevel) || existingLedgerIds.has(onboardingId)
    );
    if (hasCompletedOnboarding) {
      addEvent({
        id: onboardingId,
        amount: XP_VALUES.ONBOARDING_COMPLETE,
        category: 'ONBOARDING',
        title: 'Completed Student Onboarding',
        detail: [u.department, u.academicLevel].filter(Boolean).join(' • ') || 'Profile setup completed',
        defaultTimestamp: normalizeTimestampToIso(u.onboardingCompletedAt, joinedIso),
        isCredited: existingLedgerIds.has(onboardingId),
      });
    }

    // 2. GitHub Connect (+15 XP)
    const ghConnectId = `github_connect_${uid}`;
    const hasGitHub = Boolean(
      u.githubProfile?.username || u.githubUsernameLower || existingLedgerIds.has(ghConnectId)
    );
    if (hasGitHub) {
      const ghHandle = u.githubProfile?.displayUsername || u.githubProfile?.username || u.githubUsernameLower || 'github';
      addEvent({
        id: ghConnectId,
        amount: XP_VALUES.GITHUB_CONNECT,
        category: 'GITHUB',
        title: 'Connected GitHub Account',
        detail: `@${ghHandle}`,
        defaultTimestamp: normalizeTimestampToIso(
          u.githubSyncedAt || u.githubProfile?.lastSyncedAt,
          joinedIso
        ),
        isCredited: existingLedgerIds.has(ghConnectId),
      });
    }

    // 3. User's Projects (+100 First Project, +50 Submit, +50 Approved)
    const userProjects = projectsByAuthor.get(uid) || [];
    userProjects.sort((a, b) => {
      const ta = normalizeTimestampToIso(a.data.createdAt, joinedIso);
      const tb = normalizeTimestampToIso(b.data.createdAt, joinedIso);
      return ta.localeCompare(tb);
    });

    const firstProjId = `first_${uid}`;
    if (userProjects.length > 0 || existingLedgerIds.has(firstProjId)) {
      const firstProj = userProjects[0];
      addEvent({
        id: firstProjId,
        amount: XP_VALUES.FIRST_PROJECT,
        category: 'FIRST_PROJECT',
        title: 'First Project Milestone Bonus',
        detail: firstProj?.data?.title ? `Project: "${firstProj.data.title}"` : 'First showcase project',
        defaultTimestamp: normalizeTimestampToIso(firstProj?.data?.createdAt, joinedIso),
        isCredited: existingLedgerIds.has(firstProjId),
      });
    }

    for (const proj of userProjects) {
      const projCreatedIso = normalizeTimestampToIso(proj.data.createdAt, joinedIso);
      const submitId = `submit_${proj.id}`;
      addEvent({
        id: submitId,
        amount: XP_VALUES.SUBMIT_PROJECT,
        category: 'PROJECT_SUBMIT',
        title: 'Submitted Project',
        detail: proj.data.title || proj.id,
        defaultTimestamp: projCreatedIso,
        isCredited: existingLedgerIds.has(submitId),
      });

      const approveId = `approve_${proj.id}`;
      if (proj.data.approvalStatus === 'approved' || existingLedgerIds.has(approveId)) {
        addEvent({
          id: approveId,
          amount: XP_VALUES.PROJECT_APPROVED,
          category: 'PROJECT_APPROVE',
          title: 'Project Approved',
          detail: proj.data.title || proj.id,
          defaultTimestamp: normalizeTimestampToIso(proj.data.updatedAt || proj.data.createdAt, projCreatedIso),
          isCredited: existingLedgerIds.has(approveId),
        });
      }
    }

    // 4. User's Writings (+50 Submit, +50 Approved)
    const userWritings = writingsByAuthor.get(uid) || [];
    for (const w of userWritings) {
      const wCreatedIso = normalizeTimestampToIso(w.data.createdAt, joinedIso);
      const wSubmitId = `wsubmit_${w.id}`;
      const altSubmitId = `submit_writing_${w.id}`;
      const isSubmitCredited = existingLedgerIds.has(wSubmitId) || existingLedgerIds.has(altSubmitId);
      if (existingLedgerIds.has(altSubmitId)) handledIds.add(altSubmitId);

      addEvent({
        id: wSubmitId,
        amount: XP_VALUES.SUBMIT_PROJECT,
        category: 'WRITING_SUBMIT',
        title: 'Submitted Lit Club Writing',
        detail: w.data.title || w.id,
        defaultTimestamp: wCreatedIso,
        isCredited: isSubmitCredited,
      });

      const wApproveId = `wapprove_${w.id}`;
      const altApproveId = `approve_writing_${w.id}`;
      const isApproveCredited = existingLedgerIds.has(wApproveId) || existingLedgerIds.has(altApproveId);
      if (existingLedgerIds.has(altApproveId)) handledIds.add(altApproveId);

      if (w.data.approvalStatus === 'approved' || isApproveCredited) {
        addEvent({
          id: wApproveId,
          amount: XP_VALUES.PROJECT_APPROVED,
          category: 'WRITING_APPROVE',
          title: 'Lit Club Writing Approved',
          detail: w.data.title || w.id,
          defaultTimestamp: wCreatedIso,
          isCredited: isApproveCredited,
        });
      }
    }

    // 5. Completed Quests
    const completedQuests: string[] = Array.isArray(u.completedQuests) ? u.completedQuests : [];
    for (const qId of completedQuests) {
      const qLedgerId = `quest_${qId}_${uid}`;
      const amt =
        qId === 'quest_1_baby_steps'
          ? XP_VALUES.QUEST_1_BABY_STEPS
          : XP_VALUES.QUEST_2_SHELL_BASICS;
      const qTitle =
        qId === 'quest_1_baby_steps'
          ? 'Completed Quest 1: Baby Steps in Git'
          : 'Completed Quest 2: 0x00 Shell Basics';
      addEvent({
        id: qLedgerId,
        amount: amt,
        category: 'QUEST',
        title: qTitle,
        detail: qId,
        defaultTimestamp: joinedIso,
        isCredited: existingLedgerIds.has(qLedgerId),
      });
    }

    // 6. Any other recorded ledger IDs (Streaks, Active GitHub Days, Comments, Campaign, etc.)
    for (const lid of existingLedgerIds) {
      if (handledIds.has(lid)) continue;

      if (lid.startsWith(`streak_${uid}_`)) {
        const dateStr = lid.replace(`streak_${uid}_`, '');
        addEvent({
          id: lid,
          amount: XP_VALUES.LOGIN_STREAK,
          category: 'STREAK',
          title: '3-Day Login Streak Bonus',
          detail: `Streak milestone on ${dateStr}`,
          defaultTimestamp: `${dateStr}T12:00:00.000Z`,
          isCredited: true,
        });
      } else if (lid.startsWith(`github_${uid}_`)) {
        const dateStr = lid.replace(`github_${uid}_`, '');
        addEvent({
          id: lid,
          amount: XP_VALUES.GITHUB_ACTIVE_DAY,
          category: 'GITHUB',
          title: 'Active GitHub Coding Day',
          detail: `Public commits pushed on ${dateStr}`,
          defaultTimestamp: `${dateStr}T18:00:00.000Z`,
          isCredited: true,
        });
      } else if (lid.startsWith('cgive_')) {
        addEvent({
          id: lid,
          amount: XP_VALUES.LEAVE_COMMENT,
          category: 'ENGAGEMENT',
          title: 'Posted Project Comment',
          detail: lid,
          defaultTimestamp: joinedIso,
          isCredited: true,
        });
      } else if (lid.startsWith('campaign_approve_')) {
        addEvent({
          id: lid,
          amount: XP_VALUES.CAMPAIGN_SUBMISSION_APPROVED,
          category: 'PROJECT_APPROVE',
          title: 'Campaign Entry Approved',
          detail: lid,
          defaultTimestamp: joinedIso,
          isCredited: true,
        });
      } else if (lid.startsWith('vote_') || lid.startsWith('wvote_')) {
        // Outgoing vote marker on voter's profile (XP went to post author)
        handledIds.add(lid);
      } else if (lid.startsWith('submit_')) {
        const pid = lid.replace('submit_', '');
        const p = projectsById.get(pid);
        addEvent({
          id: lid,
          amount: XP_VALUES.SUBMIT_PROJECT,
          category: 'PROJECT_SUBMIT',
          title: 'Submitted Project',
          detail: p?.data?.title || pid,
          defaultTimestamp: joinedIso,
          isCredited: true,
        });
      } else if (lid.startsWith('approve_')) {
        const pid = lid.replace('approve_', '');
        const p = projectsById.get(pid);
        addEvent({
          id: lid,
          amount: XP_VALUES.PROJECT_APPROVED,
          category: 'PROJECT_APPROVE',
          title: 'Project Approved',
          detail: p?.data?.title || pid,
          defaultTimestamp: joinedIso,
          isCredited: true,
        });
      }
    }

    userEvents.sort((a, b) => b.timestamp.localeCompare(a.timestamp));

    const expectedMilestoneXp = userEvents.reduce((sum, ev) => sum + ev.amount, 0);
    const uncreditedEvents = userEvents.filter((ev) => ev.status === 'uncredited');
    const uncreditedEventsSum = uncreditedEvents.reduce((sum, ev) => sum + ev.amount, 0);
    const currentXp = typeof u.xp === 'number' ? u.xp : 0;
    const seasonXp = typeof u.seasonXp === 'number' ? u.seasonXp : 0;

    // If the user has uncredited events OR their currentXp is lower than expectedMilestoneXp,
    // calculate the exact XP needed so they are never short-changed or double-credited
    const uncreditedXp =
      uncreditedEvents.length > 0
        ? Math.max(expectedMilestoneXp - currentXp, uncreditedEventsSum)
        : Math.max(0, expectedMilestoneXp - currentXp);

    usersAudit.push({
      uid,
      displayName,
      email,
      photoURL,
      department,
      academicLevel,
      currentXp,
      seasonXp,
      expectedMilestoneXp,
      uncreditedXp,
      events: userEvents,
    });
  }

  allEvents.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'uncredited' ? -1 : 1;
    return b.timestamp.localeCompare(a.timestamp);
  });

  usersAudit.sort((a, b) => {
    if (b.uncreditedXp !== a.uncreditedXp) return b.uncreditedXp - a.uncreditedXp;
    if (b.currentXp !== a.currentXp) return b.currentXp - a.currentXp;
    return b.expectedMilestoneXp - a.expectedMilestoneXp;
  });

  return { users: usersAudit, allEvents };
}

/**
 * Admin action to reconcile and credit all missing XP & ledger history for a user.
 * Since `isAdmin()` has full update privileges on `/users/{userId}` in Firestore security rules,
 * this atomically credits any missing XP and records all ledger IDs and history entries.
 */
export async function adminReconcileUserXp(audit: AdminUserXpAudit): Promise<number> {
  const userRef = doc(db, 'users', audit.uid);
  let creditedDelta = 0;

  await runTransaction(db, async (tx) => {
    const snap = await tx.get(userRef);
    if (!snap.exists()) return;
    const data = snap.data() || {};
    const currentXp = typeof data.xp === 'number' ? data.xp : 0;
    const currentSeasonXp = typeof data.seasonXp === 'number' ? data.seasonXp : 0;

    const existingIds = new Set<string>(
      Array.isArray(data.xpLedgerIds) ? data.xpLedgerIds : []
    );

    const newIds: string[] = [];
    const newHistoryItems: Array<{ id: string; amount: number; createdAt: string }> = [];
    let uncreditedSum = 0;

    for (const ev of audit.events) {
      if (!existingIds.has(ev.id)) {
        newIds.push(ev.id);
        newHistoryItems.push({
          id: ev.id,
          amount: ev.amount,
          createdAt: ev.timestamp || new Date().toISOString(),
        });
        uncreditedSum += ev.amount;
      }
    }

    const targetXp = Math.max(currentXp + uncreditedSum, audit.expectedMilestoneXp);
    creditedDelta = Math.max(0, targetXp - currentXp);
    const targetSeasonXp = Math.max(currentSeasonXp + creditedDelta, targetXp);

    const updates: Record<string, any> = {};
    if (creditedDelta > 0) {
      updates.xp = targetXp;
      updates.seasonXp = targetSeasonXp;
    }
    if (newIds.length > 0) {
      updates.xpLedgerIds = arrayUnion(...newIds);
    }
    if (newHistoryItems.length > 0) {
      updates.xpHistory = arrayUnion(...newHistoryItems);
    }

    if (Object.keys(updates).length > 0) {
      tx.update(userRef, updates);
    }
  });

  return creditedDelta;
}

export async function adminReconcileAllUsersXp(
  audits: AdminUserXpAudit[]
): Promise<{ usersUpdated: number; totalXpCredited: number }> {
  let usersUpdated = 0;
  let totalXpCredited = 0;

  for (const audit of audits) {
    const hasUncreditedEvents = audit.events.some((e) => e.status === 'uncredited');
    if (audit.uncreditedXp > 0 || hasUncreditedEvents) {
      const added = await adminReconcileUserXp(audit);
      usersUpdated += 1;
      totalXpCredited += added;
    }
  }

  return { usersUpdated, totalXpCredited };
}

