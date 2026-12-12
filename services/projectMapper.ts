// Turns a project's stored fields into the Project the app uses.
//
// Pure (no Firebase imports) so it can be unit-tested: firestoreService maps every
// project document through it, and so does the copy the server-rendered page
// embeds (services/embeddedData.ts). A field that isn't listed here never reaches
// the app, so when a stored field is added, add it here too.
import { Project } from '../types';
import { cleanOldFirebaseUrl } from './utils';

function tsToISO(ts: any): string {
  if (!ts) return new Date().toISOString();
  if (ts.toDate) return ts.toDate().toISOString();
  return new Date(ts).toISOString();
}

export function projectFromStoredFields(id: string, d: any): Project {
  return {
    id,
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
    // The longer summary under Overview. Saved as '' when the author clears it.
    ...(typeof d.summary === 'string' && d.summary.trim() && { summary: d.summary }),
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
