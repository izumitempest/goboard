import { mergeTechStack } from '../shared/techStack';
import type { AwardedBadge } from '../shared/badges';
import {
  campaignFromData,
  validateCampaign,
  PUBLIC_CAMPAIGN_STATUSES,
  LEGACY_CAMPAIGN_ID,
  type Campaign,
  type CampaignStatus,
} from '../shared/campaigns';
import {
  collection,
  doc,
  addDoc,
  updateDoc,
  deleteDoc,
  getDoc,
  getDocs,
  query,
  where,
  orderBy,
  onSnapshot,
  increment,
  serverTimestamp,
  Timestamp,
  writeBatch,
  arrayUnion,
  arrayRemove,
  runTransaction,
  setDoc,
  limit,
  documentId,
  collectionGroup,
  startAfter,
  getCountFromServer,
  type QueryDocumentSnapshot,
  type DocumentData,
  type DocumentReference,
} from 'firebase/firestore';
import { updateProfile } from 'firebase/auth';
import { db, auth } from './firebase';
import { reportXpEvent, approveCampaignSubmissionOnServer } from './xpClient';
import {
  Project,
  Comment,
  ProjectUpdate,
  ProjectStatus,
  Notification,
  BoardNotice,
  Writing,
  WritingGenre,
  CampaignConfig,
  ExamPaperSubmission,
  CourseBountySummary,
  StudentVerificationStatus,
  BankDetails,
  UserPrivateDetails,
  PayoutRecord,
  GitHubProfileData,
  ProjectGitHubMeta,
  ProjectContributor,
  CampaignSubmission,
} from '../types';
import { generateSlug, cleanOldFirebaseUrl, getRank } from './utils';
import { keepMentionsInText, nameSearchPrefixes } from '../utils/mentions';
import { STATUS_CONFIG } from '../constants';
import { fetchGitHubRepoMetadata, parseGitHubRepoUrl } from './githubService';

// ─── Collection refs ───

const projectsCol = collection(db, 'projects');
const usersCol = collection(db, 'users');
const votesCol = collection(db, 'votes');
const examPapersCol = collection(db, 'examPapers');
const courseBountiesCol = collection(db, 'courseBounties');
const payoutsCol = collection(db, 'payouts');
const campaignSubmissionsCol = collection(db, 'campaignSubmissions');
const campaignsCol = collection(db, 'campaigns');

// ─── Private user details (users/{uid}/private/details) ───
// Email, bank details and student ID links live here, readable only by the owner and admins.

export function userPrivateDetailsRef(uid: string) {
  return doc(db, 'users', uid, 'private', 'details');
}

export async function getUserPrivateDetails(uid: string): Promise<UserPrivateDetails> {
  try {
    const snap = await getDoc(userPrivateDetailsRef(uid));
    return snap.exists() ? (snap.data() as UserPrivateDetails) : {};
  } catch (err) {
    console.warn('getUserPrivateDetails failed:', err);
    return {};
  }
}

export function subscribeToUserPrivateDetails(
  uid: string,
  callback: (details: UserPrivateDetails) => void
) {
  return onSnapshot(
    userPrivateDetailsRef(uid),
    (snap) => callback(snap.exists() ? (snap.data() as UserPrivateDetails) : {}),
    (err) => {
      console.warn('subscribeToUserPrivateDetails error:', err);
      callback({});
    }
  );
}

/** Admin only: every user's private details, keyed by uid. */
export async function getAllUserPrivateDetails(): Promise<Map<string, UserPrivateDetails>> {
  const map = new Map<string, UserPrivateDetails>();
  try {
    const snap = await getDocs(collectionGroup(db, 'private'));
    snap.docs.forEach((d) => {
      const uid = d.ref.parent.parent?.id;
      if (uid && d.id === 'details') map.set(uid, d.data() as UserPrivateDetails);
    });
  } catch (err) {
    console.warn('getAllUserPrivateDetails failed:', err);
  }
  return map;
}

/** Admin only: merges private details into a list of user records. */
async function withPrivateDetails<T extends { uid: string }>(users: T[]): Promise<(T & UserPrivateDetails)[]> {
  const details = await Promise.all(users.map((u) => getUserPrivateDetails(u.uid)));
  return users.map((u, i) => ({
    ...u,
    ...details[i],
    studentIdCardUrl: cleanOldFirebaseUrl(details[i].studentIdCardUrl ?? null),
  }));
}
const campaignConfigDoc = doc(db, 'settings', 'campaignConfig');

// ─── Helpers ───

/**
 * Recursively strips undefined fields from nested objects and arrays so Firestore
 * never throws "Unsupported field value: undefined". Preserves Dates, Timestamps, and FieldValues.
 */
export function sanitizeFirestoreData<T>(val: T): T {
  if (val === null || val === undefined) {
    return val;
  }
  if (Array.isArray(val)) {
    return val
      .filter((item) => item !== undefined)
      .map((item) => sanitizeFirestoreData(item)) as unknown as T;
  }
  if (typeof val === 'object') {
    const proto = Object.getPrototypeOf(val);
    if (proto === Object.prototype || proto === null) {
      const res: Record<string, any> = {};
      for (const [k, v] of Object.entries(val)) {
        if (v !== undefined) {
          res[k] = sanitizeFirestoreData(v);
        }
      }
      return res as T;
    }
  }
  return val;
}

function tsToISO(ts: any): string {
  if (!ts) return new Date().toISOString();
  if (ts.toDate) return ts.toDate().toISOString();
  return new Date(ts).toISOString();
}

/** A project from its raw stored fields (e.g. the copy api/render.ts sends with the page). */
export function projectFromData(id: string, data: any): Project {
  return projectFromDoc({ id, data: () => data });
}

function projectFromDoc(docSnap: any): Project {
  const d = docSnap.data();
  return {
    id: docSnap.id,
    slug: d.slug,
    title: d.title || '',
    description: d.description || '',
    studentName: d.studentName || '',
    displayName: d.displayName || d.studentName || '',
    level: d.level || '',
    category: d.category || 'Web Development',
    techStack: d.techStack || [],
    imageUrl: cleanOldFirebaseUrl(d.imageUrl) || '',
    screenshots: (d.screenshots || []).map(cleanOldFirebaseUrl).filter(Boolean) as string[],
    likes: d.likes || 0,
    demoUrl: d.demoUrl || undefined,
    repoUrl: d.repoUrl || undefined,
    websiteUrl: d.websiteUrl || undefined,
    datePosted: tsToISO(d.datePosted),
    comments: d.comments || [],
    status: d.status || 'idea',
    updates: d.updates || [],
    // Firestore-specific fields passed through
    ...(d.authorUid && { authorUid: d.authorUid }),
    ...(d.approvalStatus && { approvalStatus: d.approvalStatus }),
    ...(d.rejectionReason && { rejectionReason: d.rejectionReason }),
    ...(d.rejectionCode && { rejectionCode: d.rejectionCode }),
    ...(d.rejectedAt && { rejectedAt: d.rejectedAt }),
    ...(d.resubmittedAt && { resubmittedAt: d.resubmittedAt }),
    ...(d.isSuspended && { isSuspended: d.isSuspended }),
    ...(d.suspendedBy && { suspendedBy: d.suspendedBy }),
    ...(d.suspendedAt && { suspendedAt: d.suspendedAt }),
    ...(d.suspensionReason && { suspensionReason: d.suspensionReason }),
    ...(d.openToContributions !== undefined && { openToContributions: Boolean(d.openToContributions) }),
    ...(Array.isArray(d.contributionAreas) && { contributionAreas: d.contributionAreas }),
    ...(d.githubMeta && { githubMeta: d.githubMeta }),
    ...(Array.isArray(d.contributorUids) && { contributorUids: d.contributorUids }),
  } as Project & { authorUid?: string; approvalStatus?: string };
}

export async function getProjectById(projectId: string): Promise<Project | null> {
  try {
    const snap = await getDoc(doc(projectsCol, projectId));
    if (!snap.exists()) return null;
    return projectFromDoc(snap);
  } catch (err) {
    console.warn('getProjectById failed or access denied:', err);
    return null;
  }
}

export async function getProjectBySlugOrId(slugOrId: string): Promise<Project | null> {
  try {
    // First, try to find by slug
    const q = query(projectsCol, where('slug', '==', slugOrId), limit(1));
    const snap = await getDocs(q);
    if (!snap.empty) {
      return projectFromDoc(snap.docs[0]);
    }

    // Fallback to fetch by ID for older projects
    return await getProjectById(slugOrId);
  } catch (err) {
    console.warn('getProjectBySlugOrId failed or access denied:', err);
    return null;
  }
}

// ─── Projects ───

export function subscribeToProjects(
  callback: (projects: Project[]) => void,
  approvalFilter: 'approved' | 'pending' | 'all' = 'approved',
  isAdmin: boolean = false,
  userId?: string
) {
  let q;
  if (approvalFilter === 'all') {
    q = query(projectsCol, orderBy('datePosted', 'desc'));
  } else {
    q = query(
      projectsCol,
      where('approvalStatus', '==', approvalFilter),
      orderBy('datePosted', 'desc')
    );
  }

  let fallbackUnsub: (() => void) | undefined;

  const unsub = onSnapshot(
    q,
    (snapshot) => {
      let projects = snapshot.docs.map(projectFromDoc);

      // Filter out suspended projects unless user is admin or author
      if (!isAdmin) {
        projects = projects.filter(p => !p.isSuspended || (userId && p.authorUid === userId));
      }

      callback(projects);
    },
    (err) => {
      console.warn('subscribeToProjects index warning, falling back to in-memory sort:', err);
      if (approvalFilter !== 'all') {
        const fallbackQ = query(projectsCol, where('approvalStatus', '==', approvalFilter));
        fallbackUnsub = onSnapshot(
          fallbackQ,
          (snapshot) => {
            let projects = snapshot.docs.map(projectFromDoc);
            if (!isAdmin) {
              projects = projects.filter(p => !p.isSuspended || (userId && p.authorUid === userId));
            }
            projects.sort((a, b) => new Date(b.datePosted).getTime() - new Date(a.datePosted).getTime());
            callback(projects);
          },
          (fallbackErr) => {
            console.warn('subscribeToProjects fallback failed:', fallbackErr);
          }
        );
      }
    }
  );

  return () => {
    unsub();
    if (fallbackUnsub) {
      fallbackUnsub();
    }
  };
}

type ProjectAvailability = {
  available: boolean;
  titleTaken: boolean;
  slug?: string;
  message?: string;
};

const TITLE_TAKEN_MESSAGE = 'A project with this name already exists. Please choose a different title.';

/**
 * Used only when the server check is unreachable. One indexed query for an approved
 * project with the same title (the rules only let clients read approved projects),
 * instead of downloading every project.
 */
async function checkProjectAvailabilityClientFallback(title: string): Promise<ProjectAvailability> {
  const normalized = title.trim().toLowerCase();
  const baseSlug = generateSlug(title) || 'project';
  const uniqueSlug = `${baseSlug}-${Date.now().toString(36).slice(-4)}`;

  try {
    const snap = await getDocs(
      query(
        projectsCol,
        where('approvalStatus', '==', 'approved'),
        where('titleLower', '==', normalized),
        limit(1)
      )
    );
    if (!snap.empty) {
      return { available: false, titleTaken: true, slug: baseSlug, message: TITLE_TAKEN_MESSAGE };
    }
  } catch (err) {
    console.warn('Client availability check failed, using generated slug:', err);
  }
  return { available: true, titleTaken: false, slug: uniqueSlug };
}

// The modal checks the title as the student types and createProject checks again on
// submit. A short cache keeps that second check from costing another round trip.
const availabilityCache = new Map<string, { at: number; result: ProjectAvailability }>();
const AVAILABILITY_CACHE_MS = 30_000;

export async function checkProjectAvailability(title: string): Promise<ProjectAvailability> {
  const key = title.trim().toLowerCase();
  const cached = availabilityCache.get(key);
  if (cached && Date.now() - cached.at < AVAILABILITY_CACHE_MS) {
    return cached.result;
  }

  let result: ProjectAvailability | null = null;
  try {
    const currentUser = auth.currentUser;
    const token = currentUser ? await currentUser.getIdToken() : '';
    const response = await fetch('/api/project-availability', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ title }),
    });

    if (response.ok) {
      const data = await response.json();
      if (!data.fallback) result = data;
    }
  } catch (err) {
    console.warn('Server availability check unreachable, falling back to client check:', err);
  }

  if (!result) result = await checkProjectAvailabilityClientFallback(title);
  availabilityCache.set(key, { at: Date.now(), result });
  return result;
}

export async function isProjectTitleTaken(title: string): Promise<boolean> {
  try {
    const res = await checkProjectAvailability(title);
    return res.titleTaken;
  } catch (err) {
    console.warn('Availability check fallback error:', err);
    return false;
  }
}

export async function createProject(
  data: Omit<Project, 'id' | 'likes' | 'datePosted' | 'comments' | 'screenshots' | 'updates'>,
  authorUid: string
) {
  // Enforce unique title & secure slug generation via server endpoint
  const availability = await checkProjectAvailability(data.title);
  if (availability.titleTaken) {
    throw new Error(availability.message || TITLE_TAKEN_MESSAGE);
  }

  const slug = availability.slug || generateSlug(data.title) || `project-${Date.now().toString().slice(-4)}`;

  // Deep sanitize data to recursively strip undefined properties
  const cleanData = sanitizeFirestoreData(data);

  const docRef = await addDoc(projectsCol, {
    ...cleanData,
    slug,
    titleLower: data.title.trim().toLowerCase(),
    likes: 0,
    datePosted: serverTimestamp(),
    comments: [],
    screenshots: [],
    status: data.status || 'idea',
    updates: [],
    authorUid,
    approvalStatus: 'pending',
    xpMilestonesAwarded: [],
  });

  // The project is saved; the XP award doesn't need to hold up the modal. A failed
  // award is queued by reportXpEvent and retried.
  availabilityCache.delete(data.title.trim().toLowerCase());
  void reportXpEvent({ type: 'PROJECT_SUBMITTED', projectId: docRef.id }).catch(console.warn);

  return docRef.id;
}

export async function updateProjectField(projectId: string, fields: Partial<Record<string, any>>) {
  const ref = doc(db, 'projects', projectId);
  await updateDoc(ref, fields);
}

// ─── User Profile Management ───

export async function updateDisplayName(userId: string, newName: string) {
  const userRef = doc(db, 'users', userId);
  const snap = await getDoc(userRef);
  if (!snap.exists()) throw new Error('User not found');

  const data = snap.data();
  if (data.hasEditedDisplayName === true) {
    throw new Error('You can only edit your display name once');
  }

  // Update Firestore user doc
  await updateDoc(userRef, {
    displayName: newName.trim(),
    hasEditedDisplayName: true,
    displayNameEditedAt: new Date().toISOString(),
  });

  // Update Firebase Auth user profile
  const currentUser = auth.currentUser;
  if (currentUser) {
    await updateProfile(currentUser, { displayName: newName.trim() });
  }
}

export async function canPostUpdate(projectId: string, userId: string): Promise<boolean> {
  const projectRef = doc(db, 'projects', projectId);
  const projectSnap = await getDoc(projectRef);
  if (!projectSnap.exists()) return false;

  const projectData = projectSnap.data();
  if (projectData.authorUid === userId) return true;

  const userRef = doc(db, 'users', userId);
  const userSnap = await getDoc(userRef);
  if (!userSnap.exists()) return false;

  return userSnap.data().isAdmin === true;
}

export async function deleteProject(projectId: string, userId: string) {
  const userRef = doc(db, 'users', userId);
  const userSnap = await getDoc(userRef);
  if (!userSnap.exists() || !userSnap.data().isAdmin) {
    throw new Error('Only admins can delete projects');
  }

  // Delete project document
  await deleteDoc(doc(db, 'projects', projectId));

  // Delete all votes for this project
  const votesQuery = query(votesCol, where('projectId', '==', projectId));
  const votesSnap = await getDocs(votesQuery);
  const batch = writeBatch(db);
  votesSnap.docs.forEach(doc => batch.delete(doc.ref));
  await batch.commit();
}

/** Firestore batches cap at 500 operations; commit each chunk and await it. */
async function deleteInBatches(refs: DocumentReference[]): Promise<number> {
  let deleted = 0;
  for (let i = 0; i < refs.length; i += 500) {
    const batch = writeBatch(db);
    for (const ref of refs.slice(i, i + 500)) {
      batch.delete(ref);
    }
    await batch.commit();
    deleted += Math.min(500, refs.length - i);
  }
  return deleted;
}

export async function resetDatabase() {
  console.warn('⚠️  RESETTING DATABASE: Deleting all projects and votes...');

  // Collect everything first so partial failure surfaces before the first delete.
  const [projectsSnap, votesSnap] = await Promise.all([
    getDocs(projectsCol),
    getDocs(votesCol),
  ]);

  const deletedProjects = await deleteInBatches(projectsSnap.docs.map((d) => d.ref));
  const deletedVotes = await deleteInBatches(votesSnap.docs.map((d) => d.ref));

  console.log(`✓ Database reset complete. Deleted ${deletedProjects} projects and ${deletedVotes} votes. Users collection preserved.`);
}

// ─── Voting ───

export async function toggleVote(
  projectId: string,
  userId: string,
  authorUid?: string
): Promise<boolean> {
  const voteId = `${userId}_${projectId}`;
  const voteRef = doc(db, 'votes', voteId);
  const projectRef = doc(db, 'projects', projectId);

  const voteSnap = await getDoc(voteRef);

  const batch = writeBatch(db);

  if (voteSnap.exists()) {
    // Already voted — remove vote
    batch.delete(voteRef);
    batch.update(projectRef, { likes: increment(-1) });
    await batch.commit();
    return false;
  } else {
    // New vote
    batch.set(voteRef, {
      userId,
      projectId,
      createdAt: serverTimestamp(),
    });
    batch.update(projectRef, { likes: increment(1) });
    await batch.commit();

    // Report vote cast to server-authoritative XP engine (async, non-blocking)
    if (authorUid && authorUid !== userId) {
      reportXpEvent({ type: 'VOTE_CAST', projectId }).catch(console.warn);
    }

    return true;
  }
}

export async function getUserVotes(userId: string): Promise<Set<string>> {
  const q = query(votesCol, where('userId', '==', userId));
  const snap = await getDocs(q);
  const votedProjectIds = new Set<string>();
  snap.forEach(doc => votedProjectIds.add(doc.data().projectId));
  return votedProjectIds;
}

export function subscribeToUserVotes(userId: string, callback: (votes: Set<string>) => void) {
  const q = query(votesCol, where('userId', '==', userId));
  return onSnapshot(q, (snapshot) => {
    const voted = new Set<string>();
    snapshot.forEach(docSnap => {
      const d = docSnap.data();
      if (d?.projectId) voted.add(d.projectId);
    });
    callback(voted);
  });
}

export interface ProjectVoterInfo {
  userId: string;
  displayName: string;
  photoURL?: string | null;
  department?: string;
  rank?: string;
  votedAt?: string;
}

export async function getProjectVoters(projectId: string): Promise<ProjectVoterInfo[]> {
  try {
    const q = query(votesCol, where('projectId', '==', projectId));
    const snap = await getDocs(q);
    if (snap.empty) return [];

    const voterList: { userId: string; votedAt?: string }[] = [];
    snap.forEach((d) => {
      const data = d.data();
      if (data.userId) {
        let votedAt: string | undefined;
        if (data.createdAt && typeof data.createdAt.toDate === 'function') {
          votedAt = data.createdAt.toDate().toISOString();
        } else if (typeof data.createdAt === 'string') {
          votedAt = data.createdAt;
        }
        voterList.push({ userId: data.userId, votedAt });
      }
    });

    // Sort newest voters first
    voterList.sort((a, b) => {
      const timeA = a.votedAt ? new Date(a.votedAt).getTime() : 0;
      const timeB = b.votedAt ? new Date(b.votedAt).getTime() : 0;
      return timeB - timeA;
    });

    const topVoters = voterList.slice(0, 50);
    const userIds = Array.from(new Set(topVoters.map((v) => v.userId)));
    const profileMap = new Map<string, any>();

    // Chunk into batches of 30 for Firestore `in` query to minimize round-trips
    const CHUNK_SIZE = 30;
    for (let i = 0; i < userIds.length; i += CHUNK_SIZE) {
      const chunk = userIds.slice(i, i + CHUNK_SIZE);
      if (chunk.length === 0) continue;
      try {
        const userQuery = query(usersCol, where(documentId(), 'in', chunk));
        const userDocs = await getDocs(userQuery);
        userDocs.forEach((docSnap) => {
          if (docSnap.exists()) {
            const uData = docSnap.data();
            if (uData.photoURL) {
              uData.photoURL = cleanOldFirebaseUrl(uData.photoURL);
            }
            profileMap.set(docSnap.id, uData);
          }
        });
      } catch (err) {
        console.warn('Batch fetch user profiles failed:', err);
      }
    }

    return topVoters.map(({ userId, votedAt }) => {
      const profile = profileMap.get(userId);
      return {
        userId,
        displayName: profile?.displayName || 'Student Builder',
        photoURL: profile?.photoURL || null,
        department: profile?.department || undefined,
        rank: profile?.rank || 'Freshman Coder',
        votedAt,
      };
    });
  } catch (err) {
    console.warn('getProjectVoters failed:', err);
    return [];
  }
}

// ─── Comments ───

export async function addComment(projectId: string, comment: Comment) {
  const projectRef = doc(db, 'projects', projectId);
  const snap = await getDoc(projectRef);
  if (!snap.exists()) return;

  normalizeCommentParentRefs(comment);
  normalizeCommentMentions(comment);
  const notified = new Set<string>();

  const project = snap.data();
  const current = snap.data().comments || [];
  await updateDoc(projectRef, {
    comments: arrayUnion(comment),
  });

  // Create notification for project author if this is a root comment (not a reply)
  if (!comment.parentCommentId && comment.authorUid && project.authorUid && comment.authorUid !== project.authorUid) {
    notified.add(project.authorUid);
    await createNotification({
      type: 'comment',
      userId: project.authorUid,
      triggerUid: comment.authorUid,
      triggerDisplayName: comment.author,
      projectId,
      projectTitle: project.title,
      commentId: comment.id,
      ...(comment.parentUpdateId && { parentUpdateId: comment.parentUpdateId }),
      message: comment.parentCommit
        ? `${comment.author} commented on commit ${comment.parentCommit.shortSha}`
        : comment.parentUpdateId
        ? `${comment.author} commented on your update`
        : `${comment.author} commented on your project`,
      previewText: comment.content.substring(0, 100),
      viewedAt: null,
      link: {
        type: 'project',
        id: projectId,
      },
    });
  }

  // Create notification for parent comment author if this is a reply
  if (comment.parentCommentId && comment.authorUid) {
    const parentComment = current.find((c: Comment) => c.id === comment.parentCommentId);
    if (parentComment && parentComment.authorUid && parentComment.authorUid !== comment.authorUid) {
      notified.add(parentComment.authorUid);
      await createNotification({
        type: 'reply',
        userId: parentComment.authorUid,
        triggerUid: comment.authorUid,
        triggerDisplayName: comment.author,
        projectId,
        projectTitle: project.title,
        commentId: comment.id,
        parentCommentId: comment.parentCommentId,
        message: `${comment.author} replied to your comment`,
        previewText: comment.content.substring(0, 100),
        viewedAt: null,
        link: {
          type: 'project',
          id: projectId,
        },
      });
    }
  }

  // Tell everyone tagged with @ (skipping anyone already notified above)
  await notifyCommentMentions(comment, notified, {
    projectId,
    projectTitle: project.title,
    link: { type: 'project', id: projectId },
  });
}

// ─── Project Updates (Build Journey) ───

export async function addProjectUpdate(projectId: string, update: ProjectUpdate, userId: string) {
  // Check if user has permission to post update
  const hasPermission = await canPostUpdate(projectId, userId);
  if (!hasPermission) {
    throw new Error('Only the project creator and admins can post updates');
  }

  const projectRef = doc(db, 'projects', projectId);
  const snap = await getDoc(projectRef);
  if (!snap.exists()) throw new Error('Project not found');

  // Filter out undefined values before storing
  const cleanUpdate = Object.fromEntries(
    Object.entries(update).filter(([, v]) => v !== undefined)
  );

  const project = snap.data();
  const current = project.updates || [];
  await updateDoc(projectRef, {
    updates: [...current, cleanUpdate],
  });

  // Not awaited: the update is saved; watchers are told in the background
  void notifyProjectWatchers(projectId, project, {
    type: 'project_update',
    message: update.milestone
      ? `${project.title} reached a milestone: ${update.milestone}`
      : `${project.title} posted an update`,
    previewText: (update.content || '').substring(0, 100),
  });
  // Share it in the project's Discord thread (the server checks and posts once)
  if (project.approvalStatus === 'approved' && !project.isSuspended) {
    reportXpEvent({ type: 'PROJECT_UPDATE_POSTED', projectId, updateId: update.id }).catch(() => {});
  }
}

export async function updateProjectStatus(projectId: string, status: ProjectStatus) {
  const snap = await getDoc(doc(db, 'projects', projectId));
  const before = snap.exists() ? snap.data() : null;
  await updateProjectField(projectId, { status });

  if (before && before.status !== status) {
    const label = STATUS_CONFIG[status]?.label || status;
    void notifyProjectWatchers(projectId, before, {
      type: 'project_status',
      message: `${before.title} moved to ${label}`,
      previewText: `Now in the ${label} stage.`,
    });
    if (before.approvalStatus === 'approved' && !before.isSuspended) {
      reportXpEvent({ type: 'PROJECT_STATUS_CHANGED', projectId }).catch(() => {});
    }
  }
}

/**
 * Tells everyone who favourited (watches) a project about an update or stage change.
 * Runs in the poster's browser: favourites are readable by signed-in users, and anyone
 * signed in may create a notification in their own name. Never throws, so a failed
 * notification can't fail the update itself.
 */
async function notifyProjectWatchers(
  projectId: string,
  project: { title?: string },
  note: { type: 'project_update' | 'project_status'; message: string; previewText: string }
) {
  const me = auth.currentUser;
  if (!me) return;
  try {
    const watchers = await getDocs(query(collectionGroup(db, 'favorites'), where('projectId', '==', projectId)));
    const uids = [...new Set(watchers.docs.map(d => d.ref.parent.parent?.id).filter((u): u is string => !!u && u !== me.uid))];
    if (uids.length === 0) return;

    const myProfile = await getDoc(doc(db, 'users', me.uid)).catch(() => null);
    const myName = (myProfile?.exists() && myProfile.data().displayName) || me.displayName || 'A student';
    const now = new Date().toISOString();
    // Kept for a week, like collaboration requests, so watchers who visit weekly still see it
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    // Firestore batches hold up to 500 writes
    for (let i = 0; i < uids.length; i += 450) {
      const batch = writeBatch(db);
      uids.slice(i, i + 450).forEach(uid => {
        batch.set(doc(collection(db, 'users', uid, 'notifications')), {
          type: note.type,
          userId: uid,
          triggerUid: me.uid,
          triggerDisplayName: myName,
          projectId,
          projectTitle: project.title || 'A project',
          message: note.message,
          previewText: note.previewText,
          viewedAt: null,
          link: { type: 'project', id: projectId },
          createdAt: now,
          expiresAt,
        });
      });
      await batch.commit();
    }
  } catch (err) {
    console.warn('Could not notify project watchers:', err);
  }
}

// ─── Admin ───

export async function approveProject(projectId: string) {
  const projectRef = doc(db, 'projects', projectId);
  const projectSnap = await getDoc(projectRef);

  await updateProjectField(projectId, { approvalStatus: 'approved' });

  // Create notification for project author
  if (projectSnap.exists()) {
    const project = projectSnap.data();
    if (project.authorUid) {
      await createNotification({
        type: 'approval',
        userId: project.authorUid,
        triggerUid: 'ADMIN',
        triggerDisplayName: 'Admin',
        projectId,
        projectTitle: project.title,
        message: `Your project "${project.title}" has been approved!`,
        previewText: project.description.substring(0, 100),
        viewedAt: null,
        link: {
          type: 'project',
          id: projectId,
        },
      });

      // Report project approval to server-authoritative XP engine (with ledger-backed client fallback)
      await reportXpEvent({ type: 'PROJECT_APPROVED', projectId }).catch(console.warn);
    }
  }
}

export async function rejectProject(projectId: string, reason: string, code: string = 'other') {
  const trimmedReason = reason.trim();
  if (!trimmedReason) {
    throw new Error('A rejection reason is required so the student knows what to fix.');
  }
  const projectRef = doc(db, 'projects', projectId);
  const projectSnap = await getDoc(projectRef);

  await updateProjectField(projectId, {
    approvalStatus: 'rejected',
    rejectionReason: trimmedReason,
    rejectionCode: code,
    rejectedAt: new Date().toISOString(),
  });

  // Create notification for project author
  if (projectSnap.exists()) {
    const project = projectSnap.data();
    if (project.authorUid) {
      await createNotification({
        type: 'rejection',
        userId: project.authorUid,
        triggerUid: 'ADMIN',
        triggerDisplayName: 'Admin',
        projectId,
        projectTitle: project.title,
        message: `Your project "${project.title}" was not approved. Open it to see why and resubmit.`,
        previewText: trimmedReason,
        viewedAt: null,
        link: {
          type: 'project',
          id: projectId,
        },
      });
    }
  }
}

/** Author sends a rejected project back to the review queue (after fixing it). */
export async function resubmitProject(projectId: string): Promise<void> {
  await updateDoc(doc(db, 'projects', projectId), {
    approvalStatus: 'pending',
    resubmittedAt: new Date().toISOString(),
  });
}

export async function suspendProject(
  projectId: string,
  adminUid: string,
  reason: string
): Promise<void> {
  const projectRef = doc(db, 'projects', projectId);
  const projectSnap = await getDoc(projectRef);

  if (!projectSnap.exists()) throw new Error('Project not found');
  const project = projectSnap.data();

  // Update project with suspension
  await updateDoc(projectRef, {
    isSuspended: true,
    suspendedBy: adminUid,
    suspendedAt: new Date().toISOString(),
    suspensionReason: reason,
  });

  // Create notification for project author
  if (project.authorUid && project.authorUid !== adminUid) {
    await createNotification({
      type: 'suspension',
      userId: project.authorUid,
      triggerUid: adminUid,
      triggerDisplayName: 'Admin',
      projectId,
      projectTitle: project.title,
      message: `Your project "${project.title}" has been suspended`,
      previewText: reason,
      viewedAt: null,
      link: {
        type: 'project',
        id: projectId,
      },
    });
  }
}

export async function restoreProject(
  projectId: string,
  adminUid: string
): Promise<void> {
  const projectRef = doc(db, 'projects', projectId);
  const projectSnap = await getDoc(projectRef);

  if (!projectSnap.exists()) throw new Error('Project not found');
  const project = projectSnap.data();

  // Remove suspension
  await updateDoc(projectRef, {
    isSuspended: false,
    suspendedBy: null,
    suspendedAt: null,
    suspensionReason: null,
  });

  // Create notification for project author
  if (project.authorUid && project.authorUid !== adminUid) {
    await createNotification({
      type: 'approval',
      userId: project.authorUid,
      triggerUid: adminUid,
      triggerDisplayName: 'Admin',
      projectId,
      projectTitle: project.title,
      message: `Your project "${project.title}" has been restored`,
      previewText: 'Your project is now visible to all users',
      viewedAt: null,
      link: {
        type: 'project',
        id: projectId,
      },
    });
  }
}

export async function updateProjectDescription(
  projectId: string,
  userId: string,
  newDescription: string
): Promise<void> {
  const projectRef = doc(db, 'projects', projectId);
  const projectSnap = await getDoc(projectRef);

  if (!projectSnap.exists()) throw new Error('Project not found');
  const project = projectSnap.data();

  // Only allow author to edit
  if (project.authorUid !== userId) {
    throw new Error('Only the project author can edit the description');
  }

  // Update project description
  await updateDoc(projectRef, {
    description: newDescription,
  });
}

export async function updateProjectDetails(
  projectId: string,
  userId: string,
  fields: { demoUrl?: string; websiteUrl?: string; imageUrl?: string }
): Promise<void> {
  const projectRef = doc(db, 'projects', projectId);
  const projectSnap = await getDoc(projectRef);

  if (!projectSnap.exists()) throw new Error('Project not found');
  const project = projectSnap.data();

  if (project.authorUid !== userId) {
    throw new Error('Only the project author can edit project details');
  }

  await updateDoc(projectRef, fields);
}

export function subscribeToPendingProjects(callback: (projects: Project[]) => void) {
  return subscribeToProjects(callback, 'pending');
}

// ─── XP ───

// ─── Comment XP ───

export async function awardCommentXP(
  commenterId: string,
  targetId: string,
  authorUid?: string,
  targetType: 'project' | 'writing' = 'project',
  commentId?: string
) {
  return reportXpEvent({
    type: 'COMMENT_POSTED',
    targetType,
    targetId,
    commentId,
  });
}

// ─── Image Upload ───

async function uploadToCloudinary(file: File): Promise<string> {
  const cloudName = import.meta.env.VITE_CLOUDINARY_CLOUD_NAME;
  const uploadPreset = import.meta.env.VITE_CLOUDINARY_UPLOAD_PRESET;

  if (!cloudName || !uploadPreset) {
    throw new Error("Cloudinary configuration is missing. Please check your .env variables.");
  }

  const formData = new FormData();
  formData.append('file', file);
  formData.append('upload_preset', uploadPreset);

  const response = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/image/upload`, {
    method: 'POST',
    body: formData
  });

  if (!response.ok) {
    const errorData = await response.json();
    throw new Error(`Cloudinary upload failed: ${errorData.error?.message || response.statusText}`);
  }

  const data = await response.json();
  return data.secure_url;
}

export async function uploadProjectImage(
  file: File,
  _projectId: string,
  _fileName?: string
): Promise<string> {
  return uploadToCloudinary(file);
}

// ─── User Profile ───

export async function uploadUserAvatar(
  _userId: string,
  file: File
): Promise<string> {
  return uploadToCloudinary(file);
}

export async function uploadStudentIdCard(
  userId: string,
  file: File
): Promise<string> {
  const imageUrl = await uploadToCloudinary(file);
  await setDoc(
    userPrivateDetailsRef(userId),
    { studentIdCardUrl: imageUrl, verificationRejectionReason: null },
    { merge: true }
  );
  await updateDoc(doc(db, 'users', userId), {
    verificationStatus: 'pending',
  });
  return imageUrl;
}

export async function uploadUserBanner(
  userId: string,
  file: File
): Promise<string> {
  const imageUrl = await uploadToCloudinary(file);
  await updateDoc(doc(db, 'users', userId), {
    bannerUrl: imageUrl,
  });
  return imageUrl;
}

export async function getUserProfile(userId: string) {
  const snap = await getDoc(doc(db, 'users', userId));
  if (!snap.exists()) return null;
  const data = snap.data();
  if (data.photoURL) {
    data.photoURL = cleanOldFirebaseUrl(data.photoURL);
  }
  return { uid: userId, ...data };
}

export async function getUserProjects(authorUid: string): Promise<Project[]> {
  const q = query(projectsCol, where('authorUid', '==', authorUid));
  const snap = await getDocs(q);
  return snap.docs.map(projectFromDoc);
}

export async function getUserApprovedProjects(authorUid: string): Promise<Project[]> {
  try {
    const q = query(
      projectsCol,
      where('authorUid', '==', authorUid),
      where('approvalStatus', '==', 'approved')
    );
    const snap = await getDocs(q);
    return snap.docs
      .map(projectFromDoc)
      .filter(p => !p.isSuspended);
  } catch (err) {
    console.warn('getUserApprovedProjects failed or access denied:', err);
    return [];
  }
}

// ─── Notification System ───

export async function createNotification(notification: Omit<Notification, 'id' | 'createdAt' | 'expiresAt'>) {
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(); // 2 days from now

  const cleanNotification = sanitizeFirestoreData(notification);

  const userNotifRef = collection(db, 'users', notification.userId, 'notifications');
  await addDoc(userNotifRef, {
    ...cleanNotification,
    createdAt: now,
    expiresAt,
  });
}

/**
 * "Request to collaborate": tells a project's author that the signed-in student wants to
 * help, with a link to their public profile. One request per student per project: the
 * notification id is fixed, and the rules don't let the sender overwrite it.
 */
export async function requestCollaboration(params: {
  project: Pick<Project, 'id' | 'title' | 'authorUid'>;
  requester: { uid: string; displayName: string; handle?: string | null };
  note?: string;
}): Promise<void> {
  const { project, requester } = params;
  if (!project.authorUid || project.authorUid === requester.uid) {
    throw new Error("You can't request to join your own project.");
  }
  const note = (params.note || '').trim().slice(0, 280);
  const who = requester.handle ? `@${requester.handle}` : requester.displayName;
  const now = new Date().toISOString();
  const ref = doc(db, 'users', project.authorUid, 'notifications', `collab_${project.id}_${requester.uid}`);
  try {
    await setDoc(ref, {
      type: 'collab_request',
      userId: project.authorUid,
      triggerUid: requester.uid,
      triggerDisplayName: requester.displayName,
      projectId: project.id,
      projectTitle: project.title,
      message: `${who} would like to collaborate on ${project.title}.`,
      previewText: note || 'Open their profile to see their projects and GitHub.',
      viewedAt: null,
      link: { type: 'user', id: requester.handle || requester.uid },
      createdAt: now,
      // Kept for a week so the author has time to see it.
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    });
  } catch (err: any) {
    if (err?.code === 'permission-denied') {
      throw new Error("You've already sent a request for this project. The author will see it in their notifications.");
    }
    throw err;
  }
}

export async function markNotificationAsViewed(userId: string, notificationId: string) {
  const notifRef = doc(db, 'users', userId, 'notifications', notificationId);
  await updateDoc(notifRef, {
    viewedAt: new Date().toISOString(),
  });
}

export async function deleteViewedNotifications(userId: string) {
  const userNotifRef = collection(db, 'users', userId, 'notifications');
  const q = query(userNotifRef, where('expiresAt', '<', new Date().toISOString()));
  const snap = await getDocs(q);

  const batch = writeBatch(db);
  snap.docs.forEach(doc => {
    batch.delete(doc.ref);
  });
  await batch.commit();
}

export function subscribeToUserNotifications(
  userId: string,
  callback: (notifications: Notification[]) => void
) {
  const userNotifRef = collection(db, 'users', userId, 'notifications');
  const q = query(userNotifRef, orderBy('createdAt', 'desc'));

  return onSnapshot(q, (snapshot) => {
    const notifications = snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data(),
    })) as Notification[];
    callback(notifications);
  });
}

/** Keeps only tags still in the text; drops the field when there are none (Firestore rejects undefined). */
/**
 * Firestore rejects `undefined` anywhere in a document, so parent references must be
 * explicit: null for the link fields we always write, absent for the optional commit
 * ref. Shared by project and writing comments so the two paths can't drift.
 */
function normalizeCommentParentRefs(comment: Comment) {
  if (!comment.parentUpdateId) comment.parentUpdateId = null;
  if (!comment.parentCommentId) comment.parentCommentId = null;
  // Only keep the commit reference when there is one
  if (!comment.parentCommit) delete comment.parentCommit;
}

function normalizeCommentMentions(comment: Comment) {
  const kept = keepMentionsInText(comment.content || '', comment.mentions || []);
  if (kept.length) comment.mentions = kept;
  else delete comment.mentions;
}

/**
 * Notifies people tagged in a comment. Tags picked from the suggestion list carry a uid;
 * an "@Name" typed by hand still falls back to a display-name lookup, as before.
 * Skips the comment's author and anyone in `notified` (e.g. already told about a reply).
 */
async function notifyCommentMentions(
  comment: Comment,
  notified: Set<string>,
  target: { projectId: string; projectTitle: string; link: NonNullable<Notification['link']> }
) {
  const uids: string[] = (comment.mentions || []).map(m => m.uid);
  const taggedNames = (comment.mentions || []).map(m => m.name);
  for (const name of parseMentions(comment.content)) {
    if (taggedNames.some(t => t.startsWith(name) || name.startsWith(t))) continue;
    const found = await findUserByDisplayName(name);
    if (found?.uid) uids.push(found.uid);
  }
  for (const uid of uids) {
    if (!uid || uid === comment.authorUid || notified.has(uid)) continue;
    notified.add(uid);
    await createNotification({
      type: 'mention',
      userId: uid,
      triggerUid: comment.authorUid || 'unknown',
      triggerDisplayName: comment.author,
      projectId: target.projectId,
      projectTitle: target.projectTitle,
      commentId: comment.id,
      message: `${comment.author} mentioned you in a comment`,
      previewText: comment.content.substring(0, 100),
      viewedAt: null,
      link: target.link,
    });
  }
}

/** People whose display name starts with `query`, for the @ suggestion list. */
export async function searchUsersByName(
  query_: string,
  max = 6
): Promise<{ uid: string; displayName: string; photoURL: string | null; handle?: string | null }[]> {
  const usersRef = collection(db, 'users');
  const found = new Map<string, { uid: string; displayName: string; photoURL: string | null; handle?: string | null }>();
  await Promise.all(
    nameSearchPrefixes(query_).map(async prefix => {
      const q = query(usersRef, where('displayName', '>=', prefix), where('displayName', '<', prefix + '\uf8ff'), limit(max));
      const snap = await getDocs(q);
      snap.docs.forEach(d => {
        const data = d.data();
        if (data.displayName && !found.has(d.id)) {
          found.set(d.id, { uid: d.id, displayName: data.displayName, photoURL: data.photoURL || null, handle: data.handle || null });
        }
      });
    })
  );
  return [...found.values()].sort((a, b) => a.displayName.localeCompare(b.displayName)).slice(0, max);
}

export function parseMentions(text: string): string[] {
  // Matches @Name or @FirstName LastName (up to 3 words, bounded by punctuation or space)
  const mentionRegex = /@([a-zA-Z0-9_.-]+(?:\s+[a-zA-Z0-9_.-]+){0,2})(?=[,!?\s]|$)/g;
  const mentions: string[] = [];
  let match;

  while ((match = mentionRegex.exec(text)) !== null) {
    const mention = match[1].trim();
    if (mention && !mentions.includes(mention)) {
      mentions.push(mention);
    }
  }

  return mentions;
}

export async function findUserByDisplayName(displayName: string): Promise<{ uid: string; [key: string]: any } | null> {
  const trimmed = displayName.trim();
  if (!trimmed) return null;
  const usersRef = collection(db, 'users');
  const q = query(usersRef, where('displayName', '==', trimmed), limit(1));
  const snap = await getDocs(q);

  if (snap.empty) {
    // If multiple words were passed, try matching just the first word as a fallback
    const words = trimmed.split(/\s+/);
    if (words.length > 1) {
      const qFirst = query(usersRef, where('displayName', '==', words[0]), limit(1));
      const snapFirst = await getDocs(qFirst);
      if (!snapFirst.empty) {
        const d = snapFirst.docs[0];
        return { uid: d.id, ...d.data() };
      }
    }
    return null;
  }
  const d = snap.docs[0];
  return { uid: d.id, ...d.data() };
}

// ─── Board Notice ───

export async function getBoardNotice(): Promise<BoardNotice | null> {
  const docRef = doc(db, 'settings', 'boardNotice');
  const snap = await getDoc(docRef);
  if (!snap.exists()) {
    // First time: create default
    const defaultNotice: BoardNotice = {
      id: 'boardNotice',
      title: 'Board Notice',
      content: 'Post more projects to gain more XP!!',
      updatedAt: new Date().toISOString(),
    };
    await setDoc(docRef, defaultNotice);
    return defaultNotice;
  }
  return snap.data() as BoardNotice;
}

export async function updateBoardNotice(content: string, adminUid: string): Promise<void> {
  const docRef = doc(db, 'settings', 'boardNotice');
  await setDoc(docRef, {
    title: 'Board Notice',
    content,
    updatedAt: new Date().toISOString(),
    updatedBy: adminUid,
  }, { merge: true });
}

// ─── Trending Technologies ───

export async function getTrendingTechnologies(maxLimit: number = 6): Promise<{ tech: string; count: number }[]> {
  const snap = await getDocs(projectsCol);
  const techCounts: Record<string, number> = {};

  snap.docs.forEach(doc => {
    const project = doc.data();
    if (project.techStack && Array.isArray(project.techStack)) {
      project.techStack.forEach((tech: string) => {
        techCounts[tech] = (techCounts[tech] || 0) + 1;
      });
    }
  });

  return Object.entries(techCounts)
    .map(([tech, count]) => ({ tech, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, maxLimit);
}

// ─── Top Users by XP ───

export async function getTopUsersByXP(maxLimit: number = 5): Promise<any[]> {
  const q = query(
    usersCol,
    orderBy('xp', 'desc'),
    limit(maxLimit)
  );
  const snap = await getDocs(q);
  return snap.docs.map(doc => ({ uid: doc.id, ...doc.data() }));
}

// ─── Seed Data ───

// ─── Favorites ───

export async function toggleFavorite(userId: string, projectId: string): Promise<boolean> {
  const favRef = doc(db, 'users', userId, 'favorites', projectId);
  const snap = await getDoc(favRef);
  if (snap.exists()) {
    await deleteDoc(favRef);
    return false; // removed
  } else {
    // projectId makes the favourite findable as a watcher of the project
    await setDoc(favRef, { addedAt: serverTimestamp(), projectId });
    return true; // added
  }
}

export async function getUserFavorites(userId: string): Promise<Set<string>> {
  const favsCol = collection(db, 'users', userId, 'favorites');
  const snap = await getDocs(favsCol);
  return new Set(snap.docs.map(d => d.id));
}

export function subscribeToUserFavorites(userId: string, callback: (favs: Set<string>) => void) {
  const favsCol = collection(db, 'users', userId, 'favorites');
  return onSnapshot(favsCol, (snap) => {
    callback(new Set(snap.docs.map(d => d.id)));
    // Favourites saved before watching existed have no projectId, so their project
    // couldn't find them. Add it (owners may write their own favourites).
    snap.docs.forEach(d => {
      if (!d.metadata.hasPendingWrites && d.data().projectId !== d.id) {
        updateDoc(d.ref, { projectId: d.id }).catch(() => {});
      }
    });
  });
}

export async function seedProjects(projects: Project[]) {
  const snap = await getDocs(query(projectsCol));
  if (!snap.empty) return; // Already seeded

  const batch = writeBatch(db);
  projects.forEach(p => {
    const ref = doc(projectsCol);
    batch.set(ref, {
      title: p.title,
      description: p.description,
      studentName: p.studentName,
      level: p.level,
      category: p.category,
      techStack: p.techStack,
      imageUrl: p.imageUrl,
      screenshots: p.screenshots,
      likes: p.likes,
      demoUrl: p.demoUrl || null,
      repoUrl: p.repoUrl || null,
      datePosted: Timestamp.fromDate(new Date(p.datePosted)),
      comments: p.comments,
      status: p.status,
      updates: p.updates,
      authorUid: null, // seed data has no real author
      approvalStatus: 'approved', // seed data is pre-approved
    });
  });
  await batch.commit();
}

// ─── Literature Club ───

const writingsCol = collection(db, 'writings');
const litVotesCol = collection(db, 'litVotes');

function writingFromDoc(docSnap: any): Writing {
  const d = docSnap.data();
  return {
    id: docSnap.id,
    title: d.title || '',
    body: d.body || '',
    genre: d.genre || 'essay',
    displayName: d.displayName || '',
    authorPhotoURL: cleanOldFirebaseUrl(d.authorPhotoURL),
    likes: d.likes || 0,
    datePosted: tsToISO(d.datePosted),
    comments: d.comments || [],
    ...(d.authorUid && { authorUid: d.authorUid }),
    ...(d.approvalStatus && { approvalStatus: d.approvalStatus }),
    ...(d.rejectionReason && { rejectionReason: d.rejectionReason }),
    ...(d.isSuspended && { isSuspended: d.isSuspended }),
    ...(d.suspendedBy && { suspendedBy: d.suspendedBy }),
    ...(d.suspendedAt && { suspendedAt: d.suspendedAt }),
    ...(d.suspensionReason && { suspensionReason: d.suspensionReason }),
  } as Writing;
}

export async function getUserApprovedWritings(authorUid: string): Promise<Writing[]> {
  try {
    const snap = await getDocs(
      query(writingsCol, where('authorUid', '==', authorUid), where('approvalStatus', '==', 'approved'))
    );
    return snap.docs
      .map(writingFromDoc)
      .filter((w) => !w.isSuspended)
      .sort((a, b) => new Date(b.datePosted).getTime() - new Date(a.datePosted).getTime());
  } catch (err) {
    console.warn('getUserApprovedWritings failed or access denied:', err);
    return [];
  }
}

export async function getWritingById(writingId: string): Promise<Writing | null> {
  try {
    const snap = await getDoc(doc(writingsCol, writingId));
    if (!snap.exists()) return null;
    return writingFromDoc(snap);
  } catch (err) {
    console.warn('getWritingById failed or access denied:', err);
    return null;
  }
}

export function subscribeToWritings(
  callback: (writings: Writing[]) => void,
  approvalFilter: 'approved' | 'pending' | 'all' = 'approved',
  isAdmin: boolean = false,
  userId?: string
) {
  let q;
  if (approvalFilter === 'all') {
    q = query(writingsCol, orderBy('datePosted', 'desc'));
  } else {
    q = query(
      writingsCol,
      where('approvalStatus', '==', approvalFilter),
      orderBy('datePosted', 'desc')
    );
  }

  let fallbackUnsub: (() => void) | undefined;

  const unsub = onSnapshot(
    q,
    (snapshot) => {
      let writings = snapshot.docs.map(writingFromDoc);
      if (!isAdmin) {
        writings = writings.filter(w => !w.isSuspended || (userId && w.authorUid === userId));
      }
      callback(writings);
    },
    (err) => {
      console.warn('subscribeToWritings index warning, falling back to in-memory sort:', err);
      if (approvalFilter !== 'all') {
        const fallbackQ = query(writingsCol, where('approvalStatus', '==', approvalFilter));
        fallbackUnsub = onSnapshot(
          fallbackQ,
          (snapshot) => {
            let writings = snapshot.docs.map(writingFromDoc);
            if (!isAdmin) {
              writings = writings.filter(w => !w.isSuspended || (userId && w.authorUid === userId));
            }
            writings.sort((a, b) => new Date(b.datePosted).getTime() - new Date(a.datePosted).getTime());
            callback(writings);
          },
          (fallbackErr) => {
            console.warn('subscribeToWritings fallback failed:', fallbackErr);
          }
        );
      }
    }
  );

  return () => {
    unsub();
    if (fallbackUnsub) {
      fallbackUnsub();
    }
  };
}

export function subscribeToPendingWritings(callback: (writings: Writing[]) => void) {
  return subscribeToWritings(callback, 'pending');
}

export async function createWriting(
  data: { title: string; body: string; genre: WritingGenre; displayName: string; authorPhotoURL?: string | null },
  authorUid: string
) {
  const cleanData = sanitizeFirestoreData(data);

  const docRef = await addDoc(writingsCol, {
    ...cleanData,
    authorPhotoURL: data.authorPhotoURL || null,
    likes: 0,
    datePosted: serverTimestamp(),
    comments: [],
    authorUid,
    approvalStatus: 'pending',
  });

  // Report writing submission to server-authoritative XP engine
  reportXpEvent({ type: 'WRITING_SUBMITTED', writingId: docRef.id }).catch(console.warn);

  return docRef.id;
}

export async function approveWriting(writingId: string) {
  const writingRef = doc(writingsCol, writingId);
  const writingSnap = await getDoc(writingRef);
  await updateDoc(writingRef, { approvalStatus: 'approved' });

  if (writingSnap.exists()) {
    const writing = writingSnap.data();
    if (writing.authorUid) {
      await createNotification({
        type: 'approval',
        userId: writing.authorUid,
        triggerUid: 'ADMIN',
        triggerDisplayName: 'Admin',
        projectId: writingId,
        projectTitle: writing.title,
        message: `Your writing "${writing.title}" has been approved!`,
        previewText: writing.body.substring(0, 100),
        viewedAt: null,
        link: { type: 'writing', id: writingId },
      });
      // Report writing approval to server-authoritative XP engine
      reportXpEvent({ type: 'WRITING_APPROVED', writingId }).catch(console.warn);
    }
  }
}

export async function rejectWriting(writingId: string, reason?: string) {
  const writingRef = doc(writingsCol, writingId);
  const writingSnap = await getDoc(writingRef);
  await updateDoc(writingRef, {
    approvalStatus: 'rejected',
    rejectionReason: reason || '',
  });

  if (writingSnap.exists()) {
    const writing = writingSnap.data();
    if (writing.authorUid) {
      await createNotification({
        type: 'rejection',
        userId: writing.authorUid,
        triggerUid: 'ADMIN',
        triggerDisplayName: 'Admin',
        projectId: writingId,
        projectTitle: writing.title,
        message: `Your writing "${writing.title}" was not approved`,
        previewText: reason || 'No reason provided',
        viewedAt: null,
        link: { type: 'writing', id: writingId },
      });
    }
  }
}

export async function deleteWriting(writingId: string, userId: string) {
  const userRef = doc(db, 'users', userId);
  const userSnap = await getDoc(userRef);
  if (!userSnap.exists() || !userSnap.data().isAdmin) {
    throw new Error('Only admins can delete writings');
  }
  await deleteDoc(doc(writingsCol, writingId));

  const votesQuery = query(litVotesCol, where('writingId', '==', writingId));
  const votesSnap = await getDocs(votesQuery);
  const batch = writeBatch(db);
  votesSnap.docs.forEach(d => batch.delete(d.ref));
  await batch.commit();
}

export async function suspendWriting(writingId: string, adminUid: string, reason: string) {
  const writingRef = doc(writingsCol, writingId);
  const writingSnap = await getDoc(writingRef);
  if (!writingSnap.exists()) throw new Error('Writing not found');
  const writing = writingSnap.data();

  await updateDoc(writingRef, {
    isSuspended: true,
    suspendedBy: adminUid,
    suspendedAt: new Date().toISOString(),
    suspensionReason: reason,
  });

  if (writing.authorUid && writing.authorUid !== adminUid) {
    await createNotification({
      type: 'suspension',
      userId: writing.authorUid,
      triggerUid: adminUid,
      triggerDisplayName: 'Admin',
      projectId: writingId,
      projectTitle: writing.title,
      message: `Your writing "${writing.title}" has been suspended`,
      previewText: reason,
      viewedAt: null,
      link: { type: 'writing', id: writingId },
    });
  }
}

export async function restoreWriting(writingId: string, adminUid: string) {
  const writingRef = doc(writingsCol, writingId);
  const writingSnap = await getDoc(writingRef);
  if (!writingSnap.exists()) throw new Error('Writing not found');
  const writing = writingSnap.data();

  await updateDoc(writingRef, {
    isSuspended: false,
    suspendedBy: null,
    suspendedAt: null,
    suspensionReason: null,
  });

  if (writing.authorUid && writing.authorUid !== adminUid) {
    await createNotification({
      type: 'approval',
      userId: writing.authorUid,
      triggerUid: adminUid,
      triggerDisplayName: 'Admin',
      projectId: writingId,
      projectTitle: writing.title,
      message: `Your writing "${writing.title}" has been restored`,
      previewText: 'Your writing is now visible to all users',
      viewedAt: null,
      link: { type: 'writing', id: writingId },
    });
  }
}

export async function toggleWritingVote(
  writingId: string,
  userId: string,
  authorUid?: string
): Promise<boolean> {
  const voteId = `${userId}_${writingId}`;
  const voteRef = doc(litVotesCol, voteId);
  const writingRef = doc(writingsCol, writingId);
  const voteSnap = await getDoc(voteRef);
  const batch = writeBatch(db);

  if (voteSnap.exists()) {
    batch.delete(voteRef);
    batch.update(writingRef, { likes: increment(-1) });
    await batch.commit();
    return false;
  } else {
    batch.set(voteRef, { userId, writingId, createdAt: serverTimestamp() });
    batch.update(writingRef, { likes: increment(1) });
    await batch.commit();

    if (authorUid && authorUid !== userId) {
      reportXpEvent({ type: 'WRITING_VOTE_CAST', writingId }).catch(console.warn);
    }
    return true;
  }
}

export function subscribeToUserLitVotes(userId: string, callback: (votes: Set<string>) => void) {
  const q = query(litVotesCol, where('userId', '==', userId));
  return onSnapshot(q, (snapshot) => {
    const voted = new Set<string>();
    snapshot.forEach(docSnap => {
      const d = docSnap.data();
      if (d?.writingId) voted.add(d.writingId);
    });
    callback(voted);
  });
}

export async function seedWritings(writings: Omit<Writing, 'id'>[]) {
  const snap = await getDocs(query(writingsCol));
  if (!snap.empty) return;

  const batch = writeBatch(db);
  writings.forEach(w => {
    const ref = doc(writingsCol);
    batch.set(ref, {
      ...w,
      datePosted: Timestamp.fromDate(new Date(w.datePosted)),
      authorUid: null,
    });
  });
  await batch.commit();
}

export async function addWritingComment(writingId: string, comment: Comment) {
  const writingRef = doc(writingsCol, writingId);
  const snap = await getDoc(writingRef);
  if (!snap.exists()) return;

  normalizeCommentParentRefs(comment);
  normalizeCommentMentions(comment);
  const notified = new Set<string>();

  const writing = snap.data();
  const current = writing.comments || [];
  await updateDoc(writingRef, { comments: arrayUnion(comment) });

  if (!comment.parentCommentId && comment.authorUid && writing.authorUid && comment.authorUid !== writing.authorUid) {
    notified.add(writing.authorUid);
    await createNotification({
      type: 'comment',
      userId: writing.authorUid,
      triggerUid: comment.authorUid,
      triggerDisplayName: comment.author,
      projectId: writingId,
      projectTitle: writing.title,
      commentId: comment.id,
      message: `${comment.author} commented on your writing`,
      previewText: comment.content.substring(0, 100),
      viewedAt: null,
      link: { type: 'writing', id: writingId },
    });
  }

  if (comment.parentCommentId && comment.authorUid) {
    const parentComment = current.find((c: Comment) => c.id === comment.parentCommentId);
    if (parentComment && parentComment.authorUid && parentComment.authorUid !== comment.authorUid) {
      notified.add(parentComment.authorUid);
      await createNotification({
        type: 'reply',
        userId: parentComment.authorUid,
        triggerUid: comment.authorUid,
        triggerDisplayName: comment.author,
        projectId: writingId,
        projectTitle: writing.title,
        commentId: comment.id,
        parentCommentId: comment.parentCommentId,
        message: `${comment.author} replied to your comment`,
        previewText: comment.content.substring(0, 100),
        viewedAt: null,
        link: { type: 'writing', id: writingId },
      });
    }
  }

  await notifyCommentMentions(comment, notified, {
    projectId: writingId,
    projectTitle: writing.title,
    link: { type: 'writing', id: writingId },
  });
}

// ─── Season 1 Campaign & Economy ───

const CAMPAIGN_CONFIG_CACHE_KEY = 'goboard_campaign_config_v1';
const DEFAULT_PAYDAY_STORAGE_KEY = 'goboard_default_payday_iso_v1';

function getPersistentDefaultPaydayIso(): string {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const existing = window.localStorage.getItem(DEFAULT_PAYDAY_STORAGE_KEY);
      if (existing && !Number.isNaN(new Date(existing).getTime())) {
        return existing;
      }
      const created = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
      window.localStorage.setItem(DEFAULT_PAYDAY_STORAGE_KEY, created);
      return created;
    }
  } catch {
    // Ignore storage access errors
  }
  return '2026-11-05T18:00:00.000Z';
}

export const DEFAULT_CAMPAIGN_CONFIG: CampaignConfig = {
  seasonNumber: 1,
  title: 'Season 1: Exam Question Paper Bounty',
  description: 'Collect exam question papers, earn 500 GoCoins per approved course, and get paid automatically on Payday!',
  rewardPerPaper: 500,
  nairaPer500Coins: 500,
  paydayDate: getPersistentDefaultPaydayIso(),
  isActive: true,
  maxSubmissionsPerCourse: 5,
};

function readCachedCampaignConfig(): CampaignConfig {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(CAMPAIGN_CONFIG_CACHE_KEY);
      if (raw) {
        return normalizeCampaignConfig(JSON.parse(raw));
      }
    }
  } catch {
    // Ignore parse/storage errors
  }
  return DEFAULT_CAMPAIGN_CONFIG;
}

function writeCachedCampaignConfig(config: CampaignConfig): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(CAMPAIGN_CONFIG_CACHE_KEY, JSON.stringify(config));
    }
  } catch {
    // Ignore storage errors
  }
}

export function normalizeCampaignConfig(raw?: Record<string, any> | null): CampaignConfig {
  if (!raw) return DEFAULT_CAMPAIGN_CONFIG;

  let paydayDate = DEFAULT_CAMPAIGN_CONFIG.paydayDate;
  const rawDate = raw.paydayDate;
  if (rawDate) {
    if (typeof rawDate?.toDate === 'function') {
      paydayDate = rawDate.toDate().toISOString();
    } else if (typeof rawDate?.seconds === 'number') {
      paydayDate = new Date(rawDate.seconds * 1000).toISOString();
    } else {
      const parsed = new Date(rawDate);
      if (!Number.isNaN(parsed.getTime())) {
        paydayDate = parsed.toISOString();
      }
    }
  }

  return {
    ...DEFAULT_CAMPAIGN_CONFIG,
    ...raw,
    seasonNumber: Number(raw.seasonNumber ?? DEFAULT_CAMPAIGN_CONFIG.seasonNumber),
    rewardPerPaper: Number(raw.rewardPerPaper ?? DEFAULT_CAMPAIGN_CONFIG.rewardPerPaper),
    nairaPer500Coins: Number(raw.nairaPer500Coins ?? DEFAULT_CAMPAIGN_CONFIG.nairaPer500Coins),
    maxSubmissionsPerCourse: Number(raw.maxSubmissionsPerCourse ?? DEFAULT_CAMPAIGN_CONFIG.maxSubmissionsPerCourse),
    isActive: raw.isActive ?? DEFAULT_CAMPAIGN_CONFIG.isActive,
    paydayDate,
  };
}

export function normalizeCourseCode(code: string): string {
  if (!code) return '';
  // Strip slashes and non-alphanumeric characters so it is always a safe Firestore doc ID
  const clean = code
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const match = clean.match(/^([A-Z]+)\s*(\d+[A-Z]?)$/);
  if (match) {
    return `${match[1]} ${match[2]}`;
  }
  return clean;
}

export async function getCampaignConfig(): Promise<CampaignConfig> {
  try {
    const snap = await getDoc(campaignConfigDoc);
    if (snap.exists()) {
      const normalized = normalizeCampaignConfig(snap.data());
      writeCachedCampaignConfig(normalized);
      return normalized;
    }
    return readCachedCampaignConfig();
  } catch (err) {
    console.warn('Failed to fetch campaign config, using cached/default:', err);
    return readCachedCampaignConfig();
  }
}

export function subscribeToCampaignConfig(callback: (config: CampaignConfig) => void) {
  // Emit cached/default immediately so UI has a stable date before network roundtrip
  callback(readCachedCampaignConfig());

  return onSnapshot(
    campaignConfigDoc,
    (snap) => {
      if (snap.exists()) {
        const normalized = normalizeCampaignConfig(snap.data());
        writeCachedCampaignConfig(normalized);
        callback(normalized);
      } else {
        callback(readCachedCampaignConfig());
      }
    },
    (err) => {
      console.warn('Campaign config listener fallback:', err);
      callback(readCachedCampaignConfig());
    }
  );
}

export async function updateCampaignConfig(
  updates: Partial<CampaignConfig>,
  adminUid: string
): Promise<void> {
  // Read-modify-write inside a transaction: merging against the localStorage
  // cache loses concurrent admin edits (two admins overlapping in time).
  const nextConfig = await runTransaction(db, async (tx) => {
    const snap = await tx.get(campaignConfigDoc);
    const current = snap.exists()
      ? normalizeCampaignConfig(snap.data() as Record<string, any>)
      : DEFAULT_CAMPAIGN_CONFIG;
    const merged = normalizeCampaignConfig({
      ...current,
      ...updates,
      updatedAt: new Date().toISOString(),
      updatedBy: adminUid,
    });
    tx.set(campaignConfigDoc, merged, { merge: true });
    return merged;
  });

  writeCachedCampaignConfig(nextConfig);
}

export function subscribeToCourseBounties(callback: (bounties: CourseBountySummary[]) => void) {
  const q = query(courseBountiesCol, orderBy('updatedAt', 'desc'));
  return onSnapshot(
    q,
    (snap) => {
      const bounties = snap.docs.map(d => ({
        courseCode: d.id,
        ...d.data(),
      } as CourseBountySummary));
      callback(bounties);
    },
    (err) => {
      console.warn('subscribeToCourseBounties error:', err);
      callback([]);
    }
  );
}

function examPaperFromDoc(d: any): ExamPaperSubmission {
  const data = d.data();
  return {
    id: d.id,
    courseCode: data.courseCode || '',
    courseTitle: data.courseTitle || '',
    level: data.level || '',
    semester: data.semester || '',
    imageUrls: (data.imageUrls || []).map(cleanOldFirebaseUrl).filter(Boolean) as string[],
    authorUid: data.authorUid || '',
    displayName: data.displayName || 'Student',
    authorPhotoURL: cleanOldFirebaseUrl(data.authorPhotoURL) || null,
    slotNumber: data.slotNumber || 1,
    status: data.status || 'pending',
    rejectionReason: data.rejectionReason,
    createdAt: tsToISO(data.createdAt),
    reviewedAt: data.reviewedAt,
    reviewedBy: data.reviewedBy,
  };
}

export function subscribeToExamPapers(
  callback: (papers: ExamPaperSubmission[]) => void,
  statusFilter: 'all' | 'pending' | 'approved' = 'all'
) {
  const q = statusFilter === 'all'
    ? query(examPapersCol, orderBy('createdAt', 'desc'))
    : query(examPapersCol, where('status', '==', statusFilter));

  return onSnapshot(
    q,
    (snap) => {
      const papers = snap.docs
        .map(examPaperFromDoc)
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      callback(papers);
    },
    (err) => {
      console.warn('subscribeToExamPapers error:', err);
      callback([]);
    }
  );
}

export function subscribeToUserExamPapers(
  userId: string,
  callback: (papers: ExamPaperSubmission[]) => void
) {
  const q = query(examPapersCol, where('authorUid', '==', userId));
  return onSnapshot(
    q,
    (snap) => {
      const papers = snap.docs
        .map(examPaperFromDoc)
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      callback(papers);
    },
    (err) => {
      console.warn('subscribeToUserExamPapers error:', err);
      callback([]);
    }
  );
}

export async function submitExamPaper(
  data: {
    courseCode: string;
    courseTitle: string;
    level: string;
    semester: string;
    imageUrls: string[];
  },
  authorUid: string,
  displayName: string,
  authorPhotoURL?: string | null
): Promise<string> {
  const normalizedCode = normalizeCourseCode(data.courseCode);
  if (!normalizedCode) {
    throw new Error('Please enter a valid course code (e.g. CSC 301)');
  }

  const bountyDocRef = doc(db, 'courseBounties', normalizedCode);

  return await runTransaction(db, async (tx) => {
    const bountySnap = await tx.get(bountyDocRef);
    let currentCount = 0;
    let submittedUserIds: string[] = [];

    if (bountySnap.exists()) {
      const bData = bountySnap.data();
      if (bData.isCollected) {
        throw new Error(`Submissions for ${normalizedCode} have already been collected and closed.`);
      }
      submittedUserIds = bData.submittedUserIds || [];
      if (submittedUserIds.includes(authorUid)) {
        throw new Error(`You have already submitted an exam paper for ${normalizedCode}. Only 1 upload per student is allowed.`);
      }
      currentCount = bData.submissionCount || 0;
      if (currentCount >= 5) {
        throw new Error(`All 5 submission slots for ${normalizedCode} are currently full under review.`);
      }
    }

    const slotNumber = currentCount + 1;
    const newPaperRef = doc(examPapersCol);

    tx.set(newPaperRef, {
      courseCode: normalizedCode,
      courseTitle: data.courseTitle.trim(),
      level: data.level,
      semester: data.semester,
      imageUrls: data.imageUrls,
      authorUid,
      displayName,
      authorPhotoURL: authorPhotoURL || null,
      slotNumber,
      status: 'pending',
      createdAt: serverTimestamp(),
    });

    tx.set(
      bountyDocRef,
      {
        courseCode: normalizedCode,
        courseTitle: data.courseTitle.trim(),
        level: data.level,
        submissionCount: slotNumber,
        submittedUserIds: arrayUnion(authorUid),
        isCollected: false,
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );

    return newPaperRef.id;
  });
}

export async function selectCoursePaperWinner(
  paperId: string,
  courseCode: string,
  winnerUid: string,
  rewardAmount = 500
): Promise<void> {
  const normalizedCode = normalizeCourseCode(courseCode);
  const paperRef = doc(db, 'examPapers', paperId);
  const bountyRef = doc(db, 'courseBounties', normalizedCode);
  const winnerUserRef = doc(db, 'users', winnerUid);

  // Use a transaction to guard against double-clicking or concurrent approvals
  await runTransaction(db, async (tx) => {
    const [paperSnap, bountySnap] = await Promise.all([
      tx.get(paperRef),
      tx.get(bountyRef),
    ]);

    if (!paperSnap.exists()) {
      throw new Error('Paper submission not found.');
    }
    if (paperSnap.data().status === 'approved') {
      throw new Error('This paper submission has already been approved.');
    }
    if (bountySnap.exists() && bountySnap.data().isCollected) {
      throw new Error(`A winner has already been selected for ${normalizedCode}.`);
    }

    const nowIso = new Date().toISOString();

    // 1. Mark winning paper as approved
    tx.update(paperRef, {
      status: 'approved',
      reviewedAt: nowIso,
    });

    // 2. Award GoCoins to winner
    tx.update(winnerUserRef, {
      goCoins: increment(rewardAmount),
      totalGoCoinsEarned: increment(rewardAmount),
    });

    // 3. Mark course as collected
    tx.set(
      bountyRef,
      {
        courseCode: normalizedCode,
        isCollected: true,
        winnerUid,
        winnerPaperId: paperId,
        updatedAt: nowIso,
      },
      { merge: true }
    );
  });

  // 4. Close all other pending submissions for this course (single-field query to avoid composite index)
  const coursePapersQuery = query(
    examPapersCol,
    where('courseCode', '==', normalizedCode)
  );
  const coursePapersSnap = await getDocs(coursePapersQuery);
  const otherPendingDocs = coursePapersSnap.docs.filter(
    (d) => d.id !== paperId && d.data().status === 'pending'
  );

  if (otherPendingDocs.length > 0) {
    const batch = writeBatch(db);
    const nowIso = new Date().toISOString();
    otherPendingDocs.forEach((d) => {
      batch.update(d.ref, {
        status: 'not_selected',
        reviewedAt: nowIso,
      });
    });
    await batch.commit();
  }

  // 5. Send notification to winner
  await createNotification({
    type: 'paper_approved',
    userId: winnerUid,
    triggerUid: 'ADMIN',
    triggerDisplayName: 'GoBoard Campaign',
    projectId: paperId,
    projectTitle: `${normalizedCode} Exam Paper`,
    message: `🎉 Your ${normalizedCode} exam paper was chosen as the winner! +${rewardAmount} GoCoins awarded to your wallet.`,
    previewText: `Congratulations! Your submission for ${normalizedCode} was selected based on lighting and upload speed.`,
    viewedAt: null,
    link: { type: 'campaign', id: paperId },
  });

  // 6. Send polite notification to other submitters
  for (const d of otherPendingDocs) {
    const data = d.data();
    if (data.authorUid && data.authorUid !== winnerUid) {
      await createNotification({
        type: 'paper_closed',
        userId: data.authorUid,
        triggerUid: 'ADMIN',
        triggerDisplayName: 'GoBoard Campaign',
        projectId: d.id,
        projectTitle: `${normalizedCode} Exam Paper`,
        message: `Another submission was chosen for ${normalizedCode} based on lighting and upload speed.`,
        previewText: `Thank you for contributing! Keep an eye on open course bounties to snap more papers.`,
        viewedAt: null,
        link: { type: 'campaign', id: d.id },
      });
    }
  }
}

export async function rejectCoursePaper(
  paperId: string,
  reason: string,
  courseCode: string,
  authorUid: string
): Promise<void> {
  const normalizedCode = normalizeCourseCode(courseCode);
  const paperRef = doc(db, 'examPapers', paperId);
  const bountyRef = doc(db, 'courseBounties', normalizedCode);

  await runTransaction(db, async (tx) => {
    const [paperSnap, bountySnap] = await Promise.all([
      tx.get(paperRef),
      tx.get(bountyRef),
    ]);

    if (!paperSnap.exists()) {
      throw new Error('Paper submission not found.');
    }
    if (paperSnap.data().status !== 'pending') {
      throw new Error('Only pending submissions can be rejected.');
    }

    const nowIso = new Date().toISOString();
    tx.update(paperRef, {
      status: 'rejected',
      rejectionReason: reason,
      reviewedAt: nowIso,
    });

    if (bountySnap.exists()) {
      const currentCount = bountySnap.data().submissionCount || 0;
      tx.update(bountyRef, {
        submissionCount: Math.max(0, currentCount - 1),
        submittedUserIds: arrayRemove(authorUid),
        updatedAt: nowIso,
      });
    }
  });

  await createNotification({
    type: 'rejection',
    userId: authorUid,
    triggerUid: 'ADMIN',
    triggerDisplayName: 'Admin',
    projectId: paperId,
    projectTitle: `${normalizedCode} Exam Paper`,
    message: `Your ${normalizedCode} paper submission was not accepted`,
    previewText: reason || 'Image was blurry or unreadable. Your slot has been reopened so you can re-upload a clearer photo.',
    viewedAt: null,
    link: { type: 'campaign', id: paperId },
  });
}

export function subscribeToPendingVerifications(callback: (users: any[]) => void) {
  const q = query(usersCol, where('verificationStatus', '==', 'pending'));
  return onSnapshot(
    q,
    (snap) => {
      const users = snap.docs.map(d => {
        const data = d.data();
        return {
          uid: d.id,
          ...data,
          photoURL: cleanOldFirebaseUrl(data.photoURL),
        };
      });
      withPrivateDetails(users).then(callback).catch(() => callback(users));
    },
    (err) => {
      console.warn('subscribeToPendingVerifications error:', err);
      callback([]);
    }
  );
}

export function subscribeToUsersWithGoCoins(callback: (users: any[]) => void) {
  const q = query(usersCol, where('goCoins', '>', 0));
  return onSnapshot(
    q,
    (snap) => {
      const users = snap.docs
        .map(d => {
          const data = d.data();
          return {
            uid: d.id,
            ...data,
            photoURL: cleanOldFirebaseUrl(data.photoURL),
          };
        })
        .sort((a: any, b: any) => (b.goCoins || 0) - (a.goCoins || 0));
      withPrivateDetails(users).then(callback).catch(() => callback(users));
    },
    (err) => {
      console.warn('subscribeToUsersWithGoCoins error:', err);
      callback([]);
    }
  );
}

export function subscribeToPayoutHistory(callback: (payouts: PayoutRecord[]) => void) {
  const q = query(payoutsCol, orderBy('paidAt', 'desc'), limit(50));
  return onSnapshot(
    q,
    (snap) => {
      const records = snap.docs.map(d => ({
        id: d.id,
        ...d.data(),
      } as PayoutRecord));
      callback(records);
    },
    (err) => {
      console.warn('subscribeToPayoutHistory error:', err);
      callback([]);
    }
  );
}

export async function updateStudentVerification(
  userId: string,
  status: StudentVerificationStatus,
  rejectionReason?: string
): Promise<void> {
  const userRef = doc(db, 'users', userId);
  await updateDoc(userRef, {
    verificationStatus: status,
  });
  await setDoc(
    userPrivateDetailsRef(userId),
    { verificationRejectionReason: rejectionReason || null },
    { merge: true }
  );

  if (status === 'verified') {
    await createNotification({
      type: 'id_verified',
      userId,
      triggerUid: 'ADMIN',
      triggerDisplayName: 'GoBoard Admin',
      projectId: userId,
      projectTitle: 'Student ID Verification',
      message: '✅ Your Student ID has been verified! You are now qualified for Payday cashouts.',
      previewText: 'Your Verified GoUni Student badge is now active on your profile.',
      viewedAt: null,
      link: { type: 'profile', id: userId },
    });
  } else if (status === 'rejected') {
    await createNotification({
      type: 'id_rejected',
      userId,
      triggerUid: 'ADMIN',
      triggerDisplayName: 'GoBoard Admin',
      projectId: userId,
      projectTitle: 'Student ID Verification',
      message: '❌ Your Student ID card photo could not be verified.',
      previewText: rejectionReason || 'Please re-upload a clear photo of your student ID card.',
      viewedAt: null,
      link: { type: 'profile', id: userId },
    });
  }
}

export async function updateBankDetails(
  userId: string,
  bankDetails: BankDetails
): Promise<void> {
  await setDoc(
    userPrivateDetailsRef(userId),
    {
      bankDetails: {
        ...bankDetails,
        updatedAt: new Date().toISOString(),
      },
    },
    { merge: true }
  );
}

export async function updateDiscordProfile(
  userId: string,
  profileData: {
    bannerPreset?: string;
    bannerUrl?: string | null;
    bannerCustomGradient?: string | null;
    bio?: string;
    department?: string;
    academicLevel?: string;
    accentColor?: string;
  }
): Promise<void> {
  const userRef = doc(db, 'users', userId);
  await updateDoc(userRef, profileData);
}

export async function saveOnboardingDraftFields(
  userId: string,
  fields: {
    displayName?: string;
    department?: string;
    academicLevel?: string;
    interests?: string[];
  }
): Promise<void> {
  const userRef = doc(db, 'users', userId);
  await updateDoc(userRef, fields);
}

export async function markStudentAsPaid(
  studentUid: string,
  adminUid: string,
  coinsToDeduct: number,
  nairaAmount: number,
  bankDetails: BankDetails,
  seasonNumber = 1
): Promise<void> {
  if (coinsToDeduct <= 0) {
    throw new Error('Coins to deduct must be greater than 0.');
  }

  const studentRef = doc(db, 'users', studentUid);
  const payoutRef = doc(payoutsCol);

  await runTransaction(db, async (tx) => {
    const studentSnap = await tx.get(studentRef);
    if (!studentSnap.exists()) {
      throw new Error('Student profile not found.');
    }

    const studentData = studentSnap.data();
    const currentCoins = studentData.goCoins || 0;
    if (currentCoins < coinsToDeduct) {
      throw new Error(`Student only has ${currentCoins} GoCoins available.`);
    }

    const studentName = studentData.displayName || 'Student';

    // 1. Deduct paid coins safely
    tx.update(studentRef, {
      goCoins: currentCoins - coinsToDeduct,
    });

    // 2. Record payout log
    tx.set(payoutRef, {
      userId: studentUid,
      displayName: studentName,
      coinsPaid: coinsToDeduct,
      nairaAmount,
      bankDetails,
      seasonNumber,
      paidAt: new Date().toISOString(),
      paidBy: adminUid,
    });
  });

  // 3. Notify student
  await createNotification({
    type: 'payday_paid',
    userId: studentUid,
    triggerUid: adminUid,
    triggerDisplayName: 'GoBoard Payday',
    projectId: payoutRef.id,
    projectTitle: 'Payday Reward Paid',
    message: `🎉 Payday! ₦${nairaAmount.toLocaleString()} (${coinsToDeduct} GoCoins) has been transferred to your ${bankDetails.bankName} account.`,
    previewText: `Account: ${bankDetails.accountNumber} (${bankDetails.accountName})`,
    viewedAt: null,
    link: { type: 'profile', id: studentUid },
  });
}

// ─── GitHub Integration, Open-Source Collaboration & Activity Tracking ───

export async function saveUserGitHubProfile(
  userId: string,
  fallbackProfile?: GitHubProfileData,
  accessToken?: string
): Promise<{ xpAwarded: number; updatedProfile: GitHubProfileData }> {
  // Server-first GitHub sync and XP grant, with ledger-backed client fallback
  const res = await reportXpEvent({
    type: 'GITHUB_SYNC',
    profile: fallbackProfile,
    accessToken,
    githubUsername: fallbackProfile?.username,
    githubId: fallbackProfile?.githubId ? String(fallbackProfile.githubId) : undefined,
  });
  const finalProfile = res.profile || fallbackProfile;
  if (!finalProfile) {
    throw new Error(res.error || 'Failed to sync GitHub profile with server.');
  }

  // Also update user document directly to ensure immediate persistence across reloads
  try {
    const userRef = doc(db, 'users', userId);
    await updateDoc(userRef, {
      githubProfile: finalProfile,
      githubUsernameLower: finalProfile.username.toLowerCase(),
      githubSyncedAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn('Direct user doc githubProfile update warning (server may have already written via Admin SDK):', err);
  }

  return { xpAwarded: res.awarded || 0, updatedProfile: finalProfile };
}

export async function disconnectUserGitHubProfile(userId: string): Promise<void> {
  const userRef = doc(db, 'users', userId);
  await updateDoc(userRef, {
    githubProfile: null,
    githubUsernameLower: null,
  });
}

/**
 * Matches a list of GitHub repository contributors against GoBoard users who have connected their GitHub accounts.
 */
export async function matchGitHubContributorsToUsers(
  contributors: ProjectContributor[]
): Promise<{ matchedContributors: ProjectContributor[]; contributorUids: string[] }> {
  if (!contributors || contributors.length === 0) {
    return { matchedContributors: [], contributorUids: [] };
  }

  const lowerNames = Array.from(
    new Set(contributors.map((c) => c.githubUsername.toLowerCase()).filter(Boolean))
  ).slice(0, 30);

  const userMap = new Map<
    string,
    { uid: string; displayName: string; photoURL: string | null; rank: string }
  >();

  // Firestore 'in' queries support up to 30 items
  try {
    if (lowerNames.length > 0) {
      const q = query(usersCol, where('githubUsernameLower', 'in', lowerNames));
      const snap = await getDocs(q);
      snap.docs.forEach((d) => {
        const data = d.data();
        const ghLower = String(
          data.githubUsernameLower || data.githubProfile?.username || ''
        ).toLowerCase();
        if (ghLower) {
          userMap.set(ghLower, {
            uid: d.id,
            displayName: data.displayName || 'Student',
            photoURL: cleanOldFirebaseUrl(data.photoURL) || null,
            rank: getRank(data.xp || 0),
          });
        }
      });
    }
  } catch (err) {
    console.warn('matchGitHubContributorsToUsers lookup error:', err);
  }

  const contributorUidsSet = new Set<string>();
  const matchedContributors: ProjectContributor[] = contributors.map((c) => {
    const match = userMap.get(c.githubUsername.toLowerCase());
    if (match) {
      contributorUidsSet.add(match.uid);
      return {
        ...c,
        goboardUid: match.uid,
        goboardDisplayName: match.displayName,
        goboardPhotoURL: match.photoURL,
        goboardRank: match.rank,
      };
    }
    return c;
  });

  return {
    matchedContributors,
    contributorUids: Array.from(contributorUidsSet),
  };
}

/**
 * Fetches live repository metadata + contributors from GitHub, matches contributors to GoBoard students,
 * and saves the snapshot on the project document in Firestore.
 */
export async function syncAndSaveProjectGitHub(
  projectId: string,
  repoUrl: string,
  options?: {
    openToContributions?: boolean;
    contributionAreas?: string[];
    accessToken?: string;
  }
): Promise<{ githubMeta: ProjectGitHubMeta; contributorUids: string[]; techStack?: string[] }> {
  const parsed = parseGitHubRepoUrl(repoUrl);
  if (!parsed) {
    throw new Error('Please provide a valid GitHub repository URL.');
  }

  const projectRef = doc(db, 'projects', projectId);
  const [{ meta }, projectSnap] = await Promise.all([
    fetchGitHubRepoMetadata(repoUrl, options?.accessToken),
    getDoc(projectRef),
  ]);
  const { matchedContributors, contributorUids } = await matchGitHubContributorsToUsers(
    meta.contributors
  );

  const enrichedMeta: ProjectGitHubMeta = {
    ...meta,
    contributors: matchedContributors,
  };

  const updates: Record<string, any> = {
    githubMeta: enrichedMeta,
    contributorUids,
  };

  if (options?.openToContributions !== undefined) {
    updates.openToContributions = options.openToContributions;
  }
  if (options?.contributionAreas !== undefined) {
    updates.contributionAreas = options.contributionAreas;
  }

  // Keep the tech stack in step with the repo's languages (manual entries are kept).
  let techStack: string[] | undefined;
  if (projectSnap.exists()) {
    const data = projectSnap.data();
    const merged = mergeTechStack(data.techStack, data.techStackAuto, meta.languages);
    const changed =
      JSON.stringify(merged.techStack) !== JSON.stringify(data.techStack || []) ||
      JSON.stringify(merged.techStackAuto) !== JSON.stringify(data.techStackAuto || []);
    if (changed) {
      updates.techStack = merged.techStack;
      updates.techStackAuto = merged.techStackAuto;
    }
    techStack = merged.techStack;
  }

  await updateDoc(projectRef, updates);

  return { githubMeta: enrichedMeta, contributorUids, techStack };
}

export async function updateProjectCollaborationSettings(
  projectId: string,
  userId: string,
  settings: {
    openToContributions: boolean;
    contributionAreas: string[];
    contributionNeedsNote?: string;
    repoUrl?: string;
  }
): Promise<void> {
  const projectRef = doc(db, 'projects', projectId);
  const snap = await getDoc(projectRef);
  if (!snap.exists()) throw new Error('Project not found');
  const data = snap.data();
  if (data.authorUid !== userId) {
    throw new Error('Only the project author can update collaboration settings');
  }

  const updates: Record<string, any> = {
    openToContributions: settings.openToContributions,
    contributionAreas: settings.contributionAreas,
    contributionNeedsNote: settings.contributionNeedsNote?.trim() || null,
  };
  if (settings.repoUrl !== undefined) {
    updates.repoUrl = settings.repoUrl.trim() || null;
  }

  await updateDoc(projectRef, updates);
}

export async function notifyAuthorOfPullRequest(params: {
  authorUid: string;
  senderUid: string;
  senderDisplayName: string;
  projectId: string;
  projectTitle: string;
  prUrlOrTitle: string;
}): Promise<void> {
  if (params.authorUid === params.senderUid) return; // Don't notify self
  await createNotification({
    type: 'pull_request',
    userId: params.authorUid,
    triggerUid: params.senderUid,
    triggerDisplayName: params.senderDisplayName,
    projectId: params.projectId,
    projectTitle: params.projectTitle,
    previewText: `Pull request submitted on "${params.projectTitle}"`,
    message: `${params.senderDisplayName} submitted a Pull Request: ${params.prUrlOrTitle}`,
    link: {
      type: 'project',
      id: params.projectId,
    },
  });
}

/**
 * Returns approved GoBoard projects where the user is a verified GitHub contributor
 * (excluding projects authored by the user themselves, so their own projects and open-source contributions stay distinct).
 */
export async function getUserContributedProjects(userId: string): Promise<Project[]> {
  try {
    const q = query(projectsCol, where('contributorUids', 'array-contains', userId));
    const snap = await getDocs(q);
    return snap.docs
      .map(projectFromDoc)
      .filter((p) => p.authorUid !== userId && !p.isSuspended && p.approvalStatus === 'approved');
  } catch (err) {
    console.warn('getUserContributedProjects error:', err);
    return [];
  }
}

/**
 * Real-time listener for top active GitHub student builders on GoBoard.
 */
export function subscribeToTopGitHubBuilders(
  callback: (
    users: {
      uid: string;
      displayName: string;
      photoURL: string | null;
      xp: number;
      rank: string;
      githubProfile: GitHubProfileData;
    }[]
  ) => void,
  count = 10
) {
  const q = query(usersCol, orderBy('xp', 'desc'), limit(50));
  return onSnapshot(
    q,
    (snapshot) => {
      const builders = snapshot.docs
        .map((d) => {
          const data = d.data();
          if (!data.githubProfile || !data.githubProfile.username) return null;
          return {
            uid: d.id,
            displayName: data.displayName || 'Student',
            photoURL: cleanOldFirebaseUrl(data.photoURL) || null,
            xp: data.xp || 0,
            rank: getRank(data.xp || 0),
            githubProfile: data.githubProfile as GitHubProfileData,
          };
        })
        .filter(Boolean) as {
        uid: string;
        displayName: string;
        photoURL: string | null;
        xp: number;
        rank: string;
        githubProfile: GitHubProfileData;
      }[];

      // Sort by 30-day active coding days, then 30-day commits, then total stars
      builders.sort((a, b) => {
        const daysDiff =
          (b.githubProfile.activeCodingDays30d || 0) -
          (a.githubProfile.activeCodingDays30d || 0);
        if (daysDiff !== 0) return daysDiff;
        const commitsDiff =
          (b.githubProfile.recentCommits30d || 0) -
          (a.githubProfile.recentCommits30d || 0);
        if (commitsDiff !== 0) return commitsDiff;
        return (b.githubProfile.totalStars || 0) - (a.githubProfile.totalStars || 0);
      });

      callback(builders.slice(0, count));
    },
    (err) => {
      console.warn('subscribeToTopGitHubBuilders error:', err);
      callback([]);
    }
  );
}

// ─── Campaigns (written in the admin editor) ───

async function campaignTitleFor(campaignId?: string): Promise<string> {
  try {
    const snap = await getDoc(doc(campaignsCol, campaignId || LEGACY_CAMPAIGN_ID));
    if (snap.exists()) return String(snap.data().title || 'the campaign');
  } catch {
    // fall through
  }
  return 'the campaign';
}

/**
 * Live list of campaigns. Students see open, judging and closed ones; admins
 * (includeHidden) also see drafts and archived ones.
 */
export function subscribeToCampaigns(
  callback: (campaigns: Campaign[]) => void,
  opts: { includeHidden?: boolean } = {}
) {
  const q = opts.includeHidden
    ? query(campaignsCol)
    : query(campaignsCol, where('status', 'in', PUBLIC_CAMPAIGN_STATUSES));
  return onSnapshot(
    q,
    (snap) => callback(snap.docs.map((d) => campaignFromData(d.id, d.data()))),
    (err) => {
      console.warn('subscribeToCampaigns error:', err);
      callback([]);
    }
  );
}

const toTimestamp = (iso: string) => (iso ? Timestamp.fromDate(new Date(iso)) : null);

/**
 * Creates or updates a campaign. A new campaign's id is its slug; creating one whose
 * slug is already used fails instead of overwriting it.
 */
export async function saveCampaign(campaign: Campaign, adminUid: string, isNew: boolean): Promise<string> {
  const problems = validateCampaign(campaign);
  if (problems.length) throw new Error(problems[0]);

  const id = isNew ? campaign.slug : campaign.id;
  const ref = doc(campaignsCol, id);
  const { id: _omit, updatedAt: _u, updatedBy: _b, ...rest } = campaign;
  const data = {
    ...rest,
    title: rest.title.trim(),
    tagline: rest.tagline.trim(),
    rubric: rest.rubric.map((r) => ({ label: r.label.trim(), points: Number(r.points) || 0 })),
    rewards: rest.rewards.map((r) => r.trim()).filter(Boolean),
    opensAt: toTimestamp(rest.opensAt),
    closesAt: toTimestamp(rest.closesAt),
    judgingEndsAt: toTimestamp(rest.judgingEndsAt),
    updatedAt: serverTimestamp(),
    updatedBy: adminUid,
  };

  if (isNew) {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists()) throw new Error(`A campaign with the slug "${id}" already exists.`);
      tx.set(ref, { ...data, createdAt: serverTimestamp() });
    });
  } else {
    await setDoc(ref, data, { merge: true });
  }
  return id;
}

export async function setCampaignStatus(campaign: Campaign, status: CampaignStatus, adminUid: string): Promise<void> {
  const problems = validateCampaign({ ...campaign, status });
  if (problems.length) throw new Error(problems[0]);
  await updateDoc(doc(campaignsCol, campaign.id), {
    status,
    updatedAt: serverTimestamp(),
    updatedBy: adminUid,
  });
}

/** How many entries a campaign has (admins only). */
export async function countCampaignEntries(campaignId: string): Promise<number> {
  const snap = await getCountFromServer(query(campaignSubmissionsCol, where('campaignId', '==', campaignId)));
  return snap.data().count;
}

/**
 * Permanently deletes a draft or archived campaign. With `withEntries`, its entries are
 * deleted too (otherwise they stay, unlinked, in the admin entry list).
 */
export async function deleteCampaign(campaign: Campaign, opts: { withEntries: boolean }): Promise<number> {
  if (campaign.status !== 'draft' && campaign.status !== 'archived') {
    throw new Error('Archive the campaign before deleting it.');
  }
  let removed = 0;
  if (opts.withEntries) {
    const entries = await getDocs(query(campaignSubmissionsCol, where('campaignId', '==', campaign.id)));
    for (let i = 0; i < entries.docs.length; i += 400) {
      const batch = writeBatch(db);
      entries.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
    removed = entries.size;
  }
  await deleteDoc(doc(campaignsCol, campaign.id));
  return removed;
}

// ─── Campaign submissions ───

function campaignSubmissionFromDoc(docSnap: any): CampaignSubmission {
  const d = docSnap.data();
  return {
    id: docSnap.id,
    campaignId: d.campaignId || LEGACY_CAMPAIGN_ID,
    authorUid: d.authorUid || '',
    displayName: d.displayName || 'Student',
    authorPhotoURL: cleanOldFirebaseUrl(d.authorPhotoURL) || null,
    teamSize: d.teamSize === 'duo' ? 'duo' : 'solo',
    partnerUsername: d.partnerUsername || null,
    partnerUid: d.partnerUid || null,
    repoUrl: d.repoUrl || '',
    figmaUrl: d.figmaUrl || '',
    pitchSummary: d.pitchSummary || '',
    screenshots: Array.isArray(d.screenshots)
      ? (d.screenshots.map(cleanOldFirebaseUrl).filter(Boolean) as string[])
      : [],
    likes: Number(d.likes) || 0,
    votedUserIds: Array.isArray(d.votedUserIds) ? d.votedUserIds : [],
    status: d.status || 'pending',
    rejectionReason: d.rejectionReason || undefined,
    createdAt: tsToISO(d.createdAt),
    reviewedAt: d.reviewedAt || undefined,
    reviewedBy: d.reviewedBy || undefined,
  };
}

export async function submitCampaignDesign(params: {
  campaign: Campaign;
  authorUid: string;
  displayName: string;
  authorPhotoURL?: string | null;
  teamSize: 'solo' | 'duo';
  partnerUsername?: string;
  repoUrl: string;
  figmaUrl: string;
  pitchSummary: string;
  screenshotFiles?: File[];
}): Promise<string> {
  const { campaign } = params;
  // One active entry per student per campaign.
  const existingQ = query(
    campaignSubmissionsCol,
    where('authorUid', '==', params.authorUid),
    where('campaignId', '==', campaign.id)
  );
  const existingSnap = await getDocs(existingQ);
  const activeExisting = existingSnap.docs.find(
    (d) => d.data().status === 'pending' || d.data().status === 'approved' || d.data().status === 'winner'
  );
  if (activeExisting) {
    throw new Error(`You already have an active entry for ${campaign.title}.`);
  }

  // Upload screenshots to Cloudinary if provided
  const uploadedUrls: string[] = [];
  if (Array.isArray(params.screenshotFiles) && params.screenshotFiles.length > 0) {
    for (const file of params.screenshotFiles.slice(0, 5)) {
      const url = await uploadToCloudinary(file);
      uploadedUrls.push(url);
    }
  }

  const teamSize = campaign.teamMode === 'solo' ? 'solo' : params.teamSize;

  // Resolve partnerUid if duo
  let partnerUid: string | null = null;
  const cleanPartner = (params.partnerUsername || '').replace(/^@/, '').trim();
  if (teamSize === 'duo' && cleanPartner) {
    try {
      const ghQ = query(
        usersCol,
        where('githubUsernameLower', '==', cleanPartner.toLowerCase()),
        limit(1)
      );
      const ghSnap = await getDocs(ghQ);
      if (!ghSnap.empty) {
        partnerUid = ghSnap.docs[0].id;
      } else {
        const byName = await findUserByDisplayName(cleanPartner);
        if (byName) partnerUid = byName.uid;
      }
    } catch {
      // Optional resolution
    }
  }

  const docRef = await addDoc(campaignSubmissionsCol, {
    campaignId: campaign.id,
    authorUid: params.authorUid,
    displayName: params.displayName,
    authorPhotoURL: params.authorPhotoURL || null,
    teamSize,
    partnerUsername: teamSize === 'duo' && cleanPartner ? cleanPartner : null,
    partnerUid: teamSize === 'duo' ? partnerUid : null,
    repoUrl: params.repoUrl.trim(),
    figmaUrl: params.figmaUrl.trim(),
    pitchSummary: params.pitchSummary.trim(),
    screenshots: uploadedUrls,
    likes: 0,
    votedUserIds: [],
    status: 'pending',
    createdAt: serverTimestamp(),
  });

  return docRef.id;
}

export function subscribeToCampaignSubmissions(
  callback: (submissions: CampaignSubmission[]) => void,
  filterStatus: 'approved_or_winner' | 'pending' | 'all' = 'approved_or_winner',
  currentUserId?: string,
  campaignId?: string
) {
  let q;
  if (filterStatus === 'pending') {
    q = query(campaignSubmissionsCol, where('status', '==', 'pending'));
  } else if (filterStatus === 'all') {
    q = query(campaignSubmissionsCol, orderBy('createdAt', 'desc'));
  } else if (campaignId) {
    q = query(
      campaignSubmissionsCol,
      where('campaignId', '==', campaignId),
      where('status', 'in', ['approved', 'winner'])
    );
  } else {
    q = query(campaignSubmissionsCol, where('status', 'in', ['approved', 'winner']));
  }
  const inCampaign = (s: CampaignSubmission) => !campaignId || s.campaignId === campaignId;

  const unsub = onSnapshot(
    q,
    async (snap) => {
      const items = snap.docs.map(campaignSubmissionFromDoc).filter(inCampaign);
      // If currentUserId is provided and filterStatus is approved_or_winner, also include the user's own submission so they can see its status
      if (filterStatus === 'approved_or_winner' && currentUserId) {
        try {
          const ownQ = query(campaignSubmissionsCol, where('authorUid', '==', currentUserId));
          const ownSnap = await getDocs(ownQ);
          ownSnap.docs.forEach((d) => {
            const own = campaignSubmissionFromDoc(d);
            if (inCampaign(own) && !items.some((x) => x.id === d.id)) {
              items.push(own);
            }
          });
        } catch {
          // ignore
        }
      }
      items.sort((a, b) => {
        if (a.status === 'winner' && b.status !== 'winner') return -1;
        if (b.status === 'winner' && a.status !== 'winner') return 1;
        if (b.likes !== a.likes) return b.likes - a.likes;
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      });
      callback(items);
    },
    (err) => {
      console.warn('subscribeToCampaignSubmissions error:', err);
      callback([]);
    }
  );

  return unsub;
}

export async function toggleCampaignSubmissionVote(
  submissionId: string,
  userId: string
): Promise<boolean> {
  const subRef = doc(campaignSubmissionsCol, submissionId);
  return await runTransaction(db, async (tx) => {
    const snap = await tx.get(subRef);
    if (!snap.exists()) throw new Error('Submission not found');
    const data = snap.data();
    if (data.authorUid === userId || (data.partnerUid && data.partnerUid === userId)) {
      throw new Error('You cannot vote for your own campaign submission.');
    }
    const votedUserIds: string[] = Array.isArray(data.votedUserIds) ? data.votedUserIds : [];
    const alreadyVoted = votedUserIds.includes(userId);
    const currentLikes = Number(data.likes) || 0;

    if (alreadyVoted) {
      tx.update(subRef, {
        likes: Math.max(0, currentLikes - 1),
        votedUserIds: arrayRemove(userId),
      });
      return false;
    } else {
      tx.update(subRef, {
        likes: currentLikes + 1,
        votedUserIds: arrayUnion(userId),
      });
      return true;
    }
  });
}

export async function approveCampaignSubmission(
  submissionId: string,
  adminUid: string
): Promise<void> {
  const subRef = doc(campaignSubmissionsCol, submissionId);
  const snap = await getDoc(subRef);
  if (!snap.exists()) throw new Error('Submission not found');
  const data = snap.data();

  await approveCampaignSubmissionOnServer(submissionId);
  const title = await campaignTitleFor(data.campaignId);

  if (data.authorUid) {
    await createNotification({
      type: 'campaign_approved',
      userId: data.authorUid,
      triggerUid: adminUid,
      triggerDisplayName: 'GoBoard Campaign',
      projectId: submissionId,
      projectTitle: title,
      message: `🎉 Your ${title} entry is approved and live in the showcase! (+50 XP)`,
      previewText: data.pitchSummary?.slice(0, 100) || 'View in Campaign Hub',
      viewedAt: null,
      link: { type: 'campaign', id: submissionId },
    });
  }
}

export async function rejectCampaignSubmission(
  submissionId: string,
  adminUid: string,
  reason: string
): Promise<void> {
  const subRef = doc(campaignSubmissionsCol, submissionId);
  const snap = await getDoc(subRef);
  if (!snap.exists()) throw new Error('Submission not found');
  const data = snap.data();

  const title = await campaignTitleFor(data.campaignId);
  await updateDoc(subRef, {
    status: 'rejected',
    rejectionReason: reason.trim() || 'Did not meet design brief requirements.',
    reviewedAt: new Date().toISOString(),
    reviewedBy: adminUid,
  });

  if (data.authorUid) {
    await createNotification({
      type: 'campaign_rejected',
      userId: data.authorUid,
      triggerUid: adminUid,
      triggerDisplayName: 'GoBoard Campaign',
      projectId: submissionId,
      projectTitle: title,
      message: `Your ${title} entry needs revision.`,
      previewText: reason.trim() || 'Check the Campaign Hub for feedback.',
      viewedAt: null,
      link: { type: 'campaign', id: submissionId },
    });
  }
}

export async function markCampaignSubmissionWinner(
  submissionId: string,
  adminUid: string
): Promise<void> {
  const subRef = doc(campaignSubmissionsCol, submissionId);
  await updateDoc(subRef, {
    status: 'winner',
    reviewedAt: new Date().toISOString(),
    reviewedBy: adminUid,
  });
}



// ─── Public profile handles ───

/** True when nobody owns `handle` yet (or the current user owns it). */
export async function isHandleAvailable(handle: string, myUid?: string): Promise<boolean> {
  const snap = await getDoc(doc(db, 'handles', handle));
  return !snap.exists() || (!!myUid && snap.data()?.uid === myUid);
}

/** Claims a handle for the signed-in user via the server (it enforces uniqueness). */
export async function claimHandle(handle: string): Promise<string> {
  const currentUser = auth.currentUser;
  if (!currentUser) throw new Error('Sign in to choose a handle.');
  const token = await currentUser.getIdToken();
  const res = await fetch('/api/claim-handle', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ handle }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || 'Could not save your handle.');
  // A 200 without a handle (e.g. an HTML page from a proxy) means nothing was saved.
  if (typeof body?.handle !== 'string' || !body.handle) throw new Error('Could not save your handle. Please try again.');
  return body.handle;
}

/**
 * Turns the `:handle` in /u/:handle into a uid. Accepts a handle or, for people who
 * haven't picked one yet, a raw uid.
 */
export async function resolveProfileUid(handleOrUid: string): Promise<string | null> {
  const key = handleOrUid.trim();
  if (!key) return null;
  const handleSnap = await getDoc(doc(db, 'handles', key.toLowerCase()));
  if (handleSnap.exists()) return handleSnap.data()?.uid || null;
  const userSnap = await getDoc(doc(db, 'users', key));
  return userSnap.exists() ? key : null;
}


// ─── Leaderboards ───

export type LeaderboardMetric = 'xp' | 'seasonXp';
/** 'global' or one of ACADEMIC_LEVELS. */
export type LeaderboardScope = string;

export interface LeaderboardEntry {
  uid: string;
  handle: string | null;
  displayName: string;
  photoURL: string | null;
  xp: number;
  seasonXp: number;
  academicLevel: string;
  badges: AwardedBadge[];
}

function leaderboardEntryFromDoc(d: QueryDocumentSnapshot<DocumentData>): LeaderboardEntry {
  const data = d.data();
  return {
    uid: d.id,
    handle: data.handle || null,
    displayName: data.displayName || 'Student',
    photoURL: cleanOldFirebaseUrl(data.photoURL) || null,
    xp: Number(data.xp) || 0,
    seasonXp: Number(data.seasonXp) || 0,
    academicLevel: data.academicLevel || '',
    badges: Array.isArray(data.badges) ? data.badges : [],
  };
}

function leaderboardBase(scope: LeaderboardScope, metric: LeaderboardMetric) {
  const filters = scope === 'global' ? [] : [where('academicLevel', '==', scope)];
  return { filters, order: orderBy(metric, 'desc') };
}

/** One page of a leaderboard. Pass the returned cursor back to load the next page. */
export async function fetchLeaderboardPage(
  scope: LeaderboardScope,
  metric: LeaderboardMetric,
  pageSize = 25,
  cursor?: QueryDocumentSnapshot<DocumentData> | null
): Promise<{ entries: LeaderboardEntry[]; cursor: QueryDocumentSnapshot<DocumentData> | null; hasMore: boolean }> {
  const { filters, order } = leaderboardBase(scope, metric);
  const snap = await getDocs(
    query(usersCol, ...filters, order, ...(cursor ? [startAfter(cursor)] : []), limit(pageSize))
  );
  const docs = snap.docs;
  return {
    entries: docs.map(leaderboardEntryFromDoc),
    cursor: docs.length ? docs[docs.length - 1] : cursor || null,
    hasMore: docs.length === pageSize,
  };
}

/** 1-based position for a score: everyone strictly ahead, plus one. */
export async function getLeaderboardRank(
  scope: LeaderboardScope,
  metric: LeaderboardMetric,
  score: number
): Promise<number> {
  const { filters } = leaderboardBase(scope, metric);
  const snap = await getCountFromServer(query(usersCol, ...filters, where(metric, '>', score)));
  return snap.data().count + 1;
}

/** Who holds the Pioneer badge for each level (levelKey -> uid). */
export async function getPioneers(): Promise<Record<string, string>> {
  try {
    const snap = await getDocs(collection(db, 'pioneers'));
    const out: Record<string, string> = {};
    snap.docs.forEach((d) => (out[d.id] = d.data().uid));
    return out;
  } catch {
    return {};
  }
}
