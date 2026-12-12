import { normalizeAcademicLevel } from '../shared/profileOptions.js';
import { syncBadgesSafe } from './_lib/badges.js';
import { postToDiscord, postToProjectThread, type DiscordEvent } from './_lib/discord.js';

const STATUS_LABELS: Record<string, string> = { idea: 'Idea', 'in-progress': 'Building', beta: 'Beta', launched: 'Launched' };

/**
 * Posts a project comment into the project's Discord forum thread: approved, live
 * projects only, and each comment once (claimed first, released again if Discord
 * didn't take it). Never throws.
 */
async function shareCommentInThread(db: any, FieldValue: any, projectId: string, project: any, comment: any) {
  const tag = `[discord-thread] project_comment project=${projectId}:`;
  try {
    if (project.approvalStatus !== 'approved' || project.isSuspended) {
      console.log(tag, 'skipped, project is not approved or is suspended');
      return;
    }
    const threadRef = db.collection('discordThreads').doc(projectId);
    const claimed = await db.runTransaction(async (tx: any) => {
      const snap = await tx.get(threadRef);
      if ((snap.exists ? snap.data()?.postedCommentIds || [] : []).includes(comment.id)) return false;
      tx.set(threadRef, { postedCommentIds: FieldValue.arrayUnion(comment.id) }, { merge: true });
      return true;
    });
    if (!claimed) {
      console.log(tag, 'skipped, already posted', comment.id);
      return;
    }

    const comments: any[] = Array.isArray(project.comments) ? project.comments : [];
    const updates: any[] = Array.isArray(project.updates) ? project.updates : [];
    let context: string | null = null;
    if (comment.parentCommentId) {
      const parent = comments.find((c) => c.id === comment.parentCommentId);
      context = parent?.author ? `replied to ${parent.author}` : 'replied';
    } else if (comment.parentCommit?.shortSha) {
      context = `commented on commit ${comment.parentCommit.shortSha}`;
    } else if (comment.parentUpdateId) {
      const update = updates.find((u) => u.id === comment.parentUpdateId);
      context = update?.milestone ? `commented on the milestone "${update.milestone}"` : 'commented on an update';
    }

    const title = String(project.title || 'Untitled project');
    const authorSnap = project.authorUid ? await db.collection('users').doc(project.authorUid).get() : null;
    const owner = authorSnap?.data() || {};
    const outcome = await postToProjectThread(
      db,
      {
        kind: 'project_comment',
        title,
        slug: project.slug || null,
        projectId,
        author: String(comment.author || 'A student'),
        content: String(comment.content || ''),
        context,
      },
      {
        kind: 'project_approved',
        title,
        slug: project.slug || null,
        projectId,
        author: String(owner.displayName || project.displayName || project.studentName || 'A student'),
        authorHandle: owner.handle || null,
        description: typeof project.description === 'string' ? project.description : undefined,
      }
    );
    if (outcome !== 'posted-in-thread' && outcome !== 'created-thread') {
      await threadRef.set({ postedCommentIds: FieldValue.arrayRemove(comment.id) }, { merge: true });
    }
  } catch (err: any) {
    console.warn(tag, 'failed:', err?.message || err);
  }
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const [
      { getAdminDb, verifyAuth, hasServiceAccountCredentials, getVerifiedGitHubId },
      { XP_VALUES, XP_LIMITS, hasRewardableOnboarding },
      { getTodayString, readXpGrantState, applyXpGrantInTransaction, XpTransactionAccumulator },
      { fetchServerGitHubBundle },
      { FieldValue },
    ] = await Promise.all([
      import('./_lib/admin.js'),
      import('./_lib/xpRules.js'),
      import('./_lib/ledger.js'),
      import('./_lib/githubServer.js'),
      import('firebase-admin/firestore'),
    ]);

    const { type, projectId, writingId, targetType, targetId, commentId } = req.body || {};

    if (!type || typeof type !== 'string') {
      return res.status(400).json({ error: 'Event type is required.' });
    }

    // XP is server-authoritative: without Admin credentials nothing can be granted.
    if (!hasServiceAccountCredentials()) {
      console.error('[xp-event] Firebase Admin credentials are not configured.');
      return res.status(503).json({ error: 'XP service is temporarily unavailable.' });
    }

    let callerUid: string;
    let authResult: Awaited<ReturnType<typeof verifyAuth>>;
    try {
      authResult = await verifyAuth(req);
      callerUid = authResult.uid;
    } catch (err: any) {
      return res.status(err?.status || 401).json({ error: err?.message || 'Unauthorized' });
    }

    // Provider gate: only accounts with Google or GitHub linked are eligible to earn XP
    const identities = authResult.identities || {};
    const isAllowedProvider = Boolean(
      !authResult.signInProvider ||
      identities['google.com']?.length ||
      identities['github.com']?.length ||
      authResult.signInProvider === 'google.com' ||
      authResult.signInProvider === 'github.com' ||
      authResult.signInProvider === 'password' ||
      authResult.email
    );

    if (!isAllowedProvider) {
      return res.status(403).json({
        error: 'Unverified provider. Only Google and GitHub accounts are eligible for platform interactions.',
        awarded: 0,
        reason: 'PROVIDER_NOT_ALLOWED',
      });
    }

    const db = getAdminDb();
    const today = getTodayString();

    switch (type) {
      // ─────────────────────────────────────────────────────────────
      // PROJECT_SUBMITTED
      // ─────────────────────────────────────────────────────────────
      case 'PROJECT_SUBMITTED': {
        if (!projectId || typeof projectId !== 'string') {
          return res.status(400).json({ error: 'projectId is required.' });
        }

        const projectRef = db.collection('projects').doc(projectId);
        const projectSnap = await projectRef.get();
        if (!projectSnap.exists) {
          return res.status(404).json({ error: 'Project not found.' });
        }

        const project = projectSnap.data() || {};
        if (project.authorUid !== callerUid) {
          return res.status(403).json({ error: 'Only the project author can report project submission.' });
        }

        // Submission XP (and the first-project bonus) is paid when an admin approves
        // the project, so rejected or deleted junk submissions earn nothing.
        const authorSnap = await db.collection('users').doc(callerUid).get();
        const freshAuthorData = authorSnap.data() || {};
        return res.status(200).json({
          success: true,
          awarded: 0,
          reason: 'PAID_ON_APPROVAL',
          newTotalXp: Number(freshAuthorData.xp) || 0,
          newTotalSeasonXp: Number(freshAuthorData.seasonXp) || 0,
        });
      }

      // ─────────────────────────────────────────────────────────────
      // PROJECT_APPROVED
      // ─────────────────────────────────────────────────────────────
      case 'PROJECT_APPROVED': {
        if (!projectId || typeof projectId !== 'string') {
          return res.status(400).json({ error: 'projectId is required.' });
        }

        // Must be admin
        const callerDoc = await db.collection('users').doc(callerUid).get();
        if (!callerDoc.exists || callerDoc.data()?.isAdmin !== true) {
          return res.status(403).json({ error: 'Only administrators can award approval XP.' });
        }

        const projectRef = db.collection('projects').doc(projectId);
        const projectSnap = await projectRef.get();
        if (!projectSnap.exists) {
          return res.status(404).json({ error: 'Project not found.' });
        }

        const project = projectSnap.data() || {};
        const authorUid = project.authorUid;
        if (!authorUid) {
          return res.status(400).json({ error: 'Project has no authorUid.' });
        }

        if (project.approvalStatus !== 'approved') {
          return res.status(409).json({ error: 'Project is not approved.' });
        }

        // Approval pays the submission XP, the one-time first-project bonus and the
        // approval XP. Each has its own ledger entry, so projects that were already
        // paid their submission XP under the old rule are never paid twice.
        let awarded = 0;
        await db.runTransaction(async (tx) => {
          const grants: Array<{ ledgerId: string; amount: number; reason: string }> = [
            { ledgerId: `submit_${projectId}`, amount: XP_VALUES.SUBMIT_PROJECT, reason: 'SUBMIT_PROJECT' },
            { ledgerId: `first_${authorUid}`, amount: XP_VALUES.FIRST_PROJECT, reason: 'FIRST_PROJECT' },
            { ledgerId: `approve_${projectId}`, amount: XP_VALUES.PROJECT_APPROVED, reason: 'PROJECT_APPROVED' },
          ];
          // All reads first (Firestore transactions require reads before writes).
          const reads = [];
          for (const g of grants) {
            // Admin approvals bypass the daily cap.
            reads.push(await readXpGrantState(tx, db, g.ledgerId, authorUid, g.amount, today, true));
          }

          const acc = new XpTransactionAccumulator();
          grants.forEach((g, i) => {
            awarded += acc.addGrant(db, g.ledgerId, authorUid, reads[i], g.reason, today, {
              projectId,
              approvedBy: callerUid,
            });
          });
          acc.apply(tx, db);
        });

        const newBadges = await syncBadgesSafe(db, authorUid);
        const authorSnap = await db.collection('users').doc(authorUid).get();
        const freshAuthorData = authorSnap.data() || {};

        // Announce first approvals only (the XP grant is idempotent, so awarded > 0 once).
        // With the projects forum set up, the approval opens the project's own thread.
        if (awarded > 0) {
          const approved: DiscordEvent & { kind: 'project_approved' } = {
            kind: 'project_approved',
            title: String(project.title || 'Untitled project'),
            slug: project.slug || null,
            projectId,
            author: String(freshAuthorData.displayName || project.displayName || project.studentName || 'A student'),
            authorHandle: freshAuthorData.handle || null,
            description: typeof project.description === 'string' ? project.description : undefined,
          };
          if ((await postToProjectThread(db, approved)) === 'no-forum-webhook') await postToDiscord(approved);
        }
        const newTotalXp = Number(freshAuthorData.xp) || 0;
        const newTotalSeasonXp = Number(freshAuthorData.seasonXp) || 0;

        return res.status(200).json({
          success: true,
          awarded,
          newTotalXp,
          newTotalSeasonXp,
          newBadges,
        });
      }

      // ─────────────────────────────────────────────────────────────
      // VOTE_CAST
      // ─────────────────────────────────────────────────────────────
      case 'VOTE_CAST': {
        if (!projectId || typeof projectId !== 'string') {
          return res.status(400).json({ error: 'projectId is required.' });
        }

        const projectRef = db.collection('projects').doc(projectId);
        const projectSnap = await projectRef.get();
        if (!projectSnap.exists) {
          return res.status(404).json({ error: 'Project not found.' });
        }

        const project = projectSnap.data() || {};
        const authorUid = project.authorUid;
        if (!authorUid || authorUid === callerUid) {
          return res.status(200).json({ success: true, awarded: 0, reason: 'SELF_OR_NO_AUTHOR' });
        }

        // Verify the vote document exists in Firestore
        const voteRef = db.collection('votes').doc(`${callerUid}_${projectId}`);
        const voteSnap = await voteRef.get();
        if (!voteSnap.exists) {
          return res.status(400).json({ error: 'Vote record not found.' });
        }

        // Verify voter account age (>= 7 days)
        const voterDoc = await db.collection('users').doc(callerUid).get();
        const joinedAt = voterDoc.data()?.joinedAt;
        if (joinedAt) {
          const joinedMs = joinedAt.toDate ? joinedAt.toDate().getTime() : new Date(joinedAt).getTime();
          const ageDays = (Date.now() - joinedMs) / (1000 * 60 * 60 * 24);
          if (ageDays < XP_LIMITS.MIN_ACCOUNT_AGE_DAYS) {
            return res.status(200).json({ success: true, awarded: 0, reason: 'ACCOUNT_TOO_NEW' });
          }
        }

        // Verify minimum votes threshold (3 likes)
        const likes = project.likes || 0;
        if (likes < XP_LIMITS.MIN_VOTES_FOR_XP) {
          return res.status(200).json({ success: true, awarded: 0, reason: 'MIN_VOTES_NOT_REACHED' });
        }

        const voteLedgerId = `vote_${callerUid}_${projectId}`;
        let awardedVote = 0;
        let awardedMilestones = 0;

        await db.runTransaction(async (tx) => {
          // Pre-reads
          const voteRead = await readXpGrantState(
            tx,
            db,
            voteLedgerId,
            authorUid,
            XP_VALUES.RECEIVE_VOTE,
            today
          );

          // Check milestones
          const currentAwarded: number[] = project.xpMilestonesAwarded || [];
          const m10Eligible = likes >= 10 && !currentAwarded.includes(10);
          const m50Eligible = likes >= 50 && !currentAwarded.includes(50);

          let m10Read: any = null;
          let m50Read: any = null;
          if (m10Eligible) {
            m10Read = await readXpGrantState(
              tx,
              db,
              `milestone_${projectId}_10`,
              authorUid,
              XP_VALUES.VOTE_MILESTONE_10,
              today
            );
          }
          if (m50Eligible) {
            m50Read = await readXpGrantState(
              tx,
              db,
              `milestone_${projectId}_50`,
              authorUid,
              XP_VALUES.VOTE_MILESTONE_50,
              today
            );
          }

          // Writes
          const acc = new XpTransactionAccumulator();
          awardedVote = acc.addGrant(
            db,
            voteLedgerId,
            authorUid,
            voteRead,
            'RECEIVE_VOTE',
            today,
            { projectId, voterUid: callerUid }
          );

          const updatedMilestones = [...currentAwarded];
          if (m10Read) {
            const m10Awarded = acc.addGrant(
              db,
              `milestone_${projectId}_10`,
              authorUid,
              m10Read,
              'VOTE_MILESTONE_10',
              today,
              { projectId }
            );
            if (m10Awarded > 0) {
              awardedMilestones += m10Awarded;
              updatedMilestones.push(10);
            }
          }
          if (m50Read) {
            const m50Awarded = acc.addGrant(
              db,
              `milestone_${projectId}_50`,
              authorUid,
              m50Read,
              'VOTE_MILESTONE_50',
              today,
              { projectId }
            );
            if (m50Awarded > 0) {
              awardedMilestones += m50Awarded;
              updatedMilestones.push(50);
            }
          }

          acc.apply(tx, db);

          if (updatedMilestones.length > currentAwarded.length) {
            tx.update(projectRef, { xpMilestonesAwarded: updatedMilestones });
          }
        });

        return res.status(200).json({ success: true, awarded: awardedVote + awardedMilestones });
      }

      // ─────────────────────────────────────────────────────────────
      // COMMENT_POSTED
      // ─────────────────────────────────────────────────────────────
      case 'COMMENT_POSTED': {
        const collectionName = targetType === 'writing' ? 'writings' : 'projects';
        const docId = targetId || projectId;
        if (!docId || !commentId) {
          return res.status(400).json({ error: 'targetId (or projectId) and commentId are required.' });
        }

        const targetRef = db.collection(collectionName).doc(docId);
        const targetSnap = await targetRef.get();
        if (!targetSnap.exists) {
          return res.status(404).json({ error: 'Target post not found.' });
        }

        const targetData = targetSnap.data() || {};
        const comments = targetData.comments || [];
        const foundComment = comments.find((c: any) => c.id === commentId);
        if (!foundComment || foundComment.authorUid !== callerUid) {
          return res.status(400).json({ error: 'Valid comment authored by caller not found.' });
        }

        // Every project comment goes to the project's Discord thread, before the XP
        // checks below (which return early for comments that earn nothing).
        if (collectionName === 'projects') {
          await shareCommentInThread(db, FieldValue, docId, targetData, foundComment);
        }

        // Verify minimum votes threshold (3 likes)
        if ((targetData.likes || 0) < XP_LIMITS.MIN_VOTES_FOR_XP) {
          return res.status(200).json({ success: true, awarded: 0, reason: 'MIN_VOTES_NOT_REACHED' });
        }

        // Verify commenter account age (>= 7 days)
        const commenterDoc = await db.collection('users').doc(callerUid).get();
        const joinedAt = commenterDoc.data()?.joinedAt;
        if (joinedAt) {
          const joinedMs = joinedAt.toDate ? joinedAt.toDate().getTime() : new Date(joinedAt).getTime();
          const ageDays = (Date.now() - joinedMs) / (1000 * 60 * 60 * 24);
          if (ageDays < XP_LIMITS.MIN_ACCOUNT_AGE_DAYS) {
            return res.status(200).json({ success: true, awarded: 0, reason: 'ACCOUNT_TOO_NEW' });
          }
        }

        const authorUid = targetData.authorUid;
        const commenterLedgerId = `cgive_${docId}_${commentId}`;
        const authorLedgerId = `crecv_${docId}_${commentId}`;

        let totalAwarded = 0;
        await db.runTransaction(async (tx) => {
          // Pre-reads
          const commenterRead = await readXpGrantState(
            tx,
            db,
            commenterLedgerId,
            callerUid,
            XP_VALUES.LEAVE_COMMENT,
            today
          );

          let authorRead: any = null;
          if (authorUid && authorUid !== callerUid) {
            authorRead = await readXpGrantState(
              tx,
              db,
              authorLedgerId,
              authorUid,
              XP_VALUES.RECEIVE_COMMENT,
              today
            );
          }

          // Check commenter's daily comment cap
          const commenterData = commenterDoc.data() || {};
          const commentXpToday = commenterData.lastCommentXpDate === today ? (commenterData.commentXpToday || 0) : 0;
          let awardableCommenter = 0;
          if (commentXpToday < XP_LIMITS.COMMENT_XP_DAILY_CAP) {
            awardableCommenter = Math.min(
              commenterRead.grantAmount,
              XP_LIMITS.COMMENT_XP_DAILY_CAP - commentXpToday
            );
          }

          // Writes
          const acc = new XpTransactionAccumulator();

          if (awardableCommenter > 0) {
            commenterRead.grantAmount = awardableCommenter;
            const awardedCommenter = acc.addGrant(
              db,
              commenterLedgerId,
              callerUid,
              commenterRead,
              'LEAVE_COMMENT',
              today,
              { targetId: docId, commentId }
            );
            if (awardedCommenter > 0) {
              totalAwarded += awardedCommenter;
              acc.setUserExtraFields(callerUid, {
                commentXpToday: commentXpToday + awardedCommenter,
                lastCommentXpDate: today,
              });
            }
          }

          if (authorRead) {
            const awardedAuthor = acc.addGrant(
              db,
              authorLedgerId,
              authorUid,
              authorRead,
              'RECEIVE_COMMENT',
              today,
              { targetId: docId, commentId, commenterUid: callerUid }
            );
            totalAwarded += awardedAuthor;
          }

          acc.apply(tx, db);
        });

        return res.status(200).json({ success: true, awarded: totalAwarded });
      }

      // ─────────────────────────────────────────────────────────────
      // WRITING_SUBMITTED
      // ─────────────────────────────────────────────────────────────
      case 'WRITING_SUBMITTED': {
        if (!writingId || typeof writingId !== 'string') {
          return res.status(400).json({ error: 'writingId is required.' });
        }

        const writingRef = db.collection('writings').doc(writingId);
        const writingSnap = await writingRef.get();
        if (!writingSnap.exists) {
          return res.status(404).json({ error: 'Writing not found.' });
        }

        const writing = writingSnap.data() || {};
        if (writing.authorUid !== callerUid) {
          return res.status(403).json({ error: 'Only the writing author can report submission.' });
        }

        // Submission XP is paid when an admin approves the writing.
        return res.status(200).json({ success: true, awarded: 0, reason: 'PAID_ON_APPROVAL' });
      }

      // ─────────────────────────────────────────────────────────────
      // WRITING_APPROVED
      // ─────────────────────────────────────────────────────────────
      case 'WRITING_APPROVED': {
        if (!writingId || typeof writingId !== 'string') {
          return res.status(400).json({ error: 'writingId is required.' });
        }

        const callerDoc = await db.collection('users').doc(callerUid).get();
        if (!callerDoc.exists || callerDoc.data()?.isAdmin !== true) {
          return res.status(403).json({ error: 'Only administrators can award approval XP.' });
        }

        const writingRef = db.collection('writings').doc(writingId);
        const writingSnap = await writingRef.get();
        if (!writingSnap.exists) {
          return res.status(404).json({ error: 'Writing not found.' });
        }

        const writing = writingSnap.data() || {};
        const authorUid = writing.authorUid;
        if (!authorUid) {
          return res.status(400).json({ error: 'Writing has no authorUid.' });
        }

        if (writing.approvalStatus !== 'approved') {
          return res.status(409).json({ error: 'Writing is not approved.' });
        }

        // Approval pays the submission XP and the approval XP. Writings paid their
        // submission XP under the old rule (wsubmit_ or the reconcile's
        // submit_writing_ entry) are not paid again.
        let awarded = 0;
        await db.runTransaction(async (tx) => {
          const legacySubmit = await tx.get(db.collection('xpLedger').doc(`submit_writing_${writingId}`));
          const submitRead = await readXpGrantState(
            tx,
            db,
            `wsubmit_${writingId}`,
            authorUid,
            XP_VALUES.SUBMIT_PROJECT,
            today,
            true
          );
          const approveRead = await readXpGrantState(
            tx,
            db,
            `wapprove_${writingId}`,
            authorUid,
            XP_VALUES.PROJECT_APPROVED,
            today,
            true
          );

          const acc = new XpTransactionAccumulator();
          if (!legacySubmit.exists) {
            awarded += acc.addGrant(db, `wsubmit_${writingId}`, authorUid, submitRead, 'SUBMIT_PROJECT', today, {
              writingId,
              approvedBy: callerUid,
            });
          }
          awarded += acc.addGrant(db, `wapprove_${writingId}`, authorUid, approveRead, 'PROJECT_APPROVED', today, {
            writingId,
            approvedBy: callerUid,
          });
          acc.apply(tx, db);
        });

        const authorSnap = await db.collection('users').doc(authorUid).get();
        const freshAuthorData = authorSnap.data() || {};
        const newTotalXp = Number(freshAuthorData.xp) || 0;
        const newTotalSeasonXp = Number(freshAuthorData.seasonXp) || 0;

        return res.status(200).json({
          success: true,
          awarded,
          newTotalXp,
          newTotalSeasonXp,
        });
      }

      // ─────────────────────────────────────────────────────────────
      // WRITING_VOTE_CAST
      // ─────────────────────────────────────────────────────────────
      case 'WRITING_VOTE_CAST': {
        if (!writingId || typeof writingId !== 'string') {
          return res.status(400).json({ error: 'writingId is required.' });
        }

        const writingRef = db.collection('writings').doc(writingId);
        const writingSnap = await writingRef.get();
        if (!writingSnap.exists) {
          return res.status(404).json({ error: 'Writing not found.' });
        }

        const writing = writingSnap.data() || {};
        const authorUid = writing.authorUid;
        if (!authorUid || authorUid === callerUid) {
          return res.status(200).json({ success: true, awarded: 0, reason: 'SELF_OR_NO_AUTHOR' });
        }

        const voteRef = db.collection('litVotes').doc(`${callerUid}_${writingId}`);
        const voteSnap = await voteRef.get();
        if (!voteSnap.exists) {
          return res.status(400).json({ error: 'Lit vote record not found.' });
        }

        const voterDoc = await db.collection('users').doc(callerUid).get();
        const joinedAt = voterDoc.data()?.joinedAt;
        if (joinedAt) {
          const joinedMs = joinedAt.toDate ? joinedAt.toDate().getTime() : new Date(joinedAt).getTime();
          const ageDays = (Date.now() - joinedMs) / (1000 * 60 * 60 * 24);
          if (ageDays < XP_LIMITS.MIN_ACCOUNT_AGE_DAYS) {
            return res.status(200).json({ success: true, awarded: 0, reason: 'ACCOUNT_TOO_NEW' });
          }
        }

        if ((writing.likes || 0) < XP_LIMITS.MIN_VOTES_FOR_XP) {
          return res.status(200).json({ success: true, awarded: 0, reason: 'MIN_VOTES_NOT_REACHED' });
        }

        const voteLedgerId = `wvote_${callerUid}_${writingId}`;
        let awardedVote = 0;
        await db.runTransaction(async (tx) => {
          const voteRead = await readXpGrantState(
            tx,
            db,
            voteLedgerId,
            authorUid,
            XP_VALUES.RECEIVE_VOTE,
            today
          );

          const acc = new XpTransactionAccumulator();
          awardedVote = acc.addGrant(
            db,
            voteLedgerId,
            authorUid,
            voteRead,
            'RECEIVE_VOTE',
            today,
            { writingId, voterUid: callerUid }
          );
          acc.apply(tx, db);
        });

        return res.status(200).json({ success: true, awarded: awardedVote });
      }

      // ─────────────────────────────────────────────────────────────
      // DAILY_LOGIN
      // ─────────────────────────────────────────────────────────────
      case 'DAILY_LOGIN': {
        const userRef = db.collection('users').doc(callerUid);
        const yesterday = new Date(Date.now() - 86400000).toISOString().split('T')[0];

        let awarded = 0;
        let finalStreak = 1;

        await db.runTransaction(async (tx) => {
          const userSnap = await tx.get(userRef);
          if (!userSnap.exists) return;

          const data = userSnap.data() || {};
          if (data.lastLoginDate === today) {
            finalStreak = data.streakDays || 1;
            return; // Already logged in today
          }

          let newStreak = 1;
          if (data.lastLoginDate === yesterday) {
            newStreak = (data.streakDays || 1) + 1;
          }
          finalStreak = newStreak;

          const streakLedgerId = `streak_${callerUid}_${today}`;
          let streakRead: any = null;
          if (newStreak % 3 === 0) {
            streakRead = await readXpGrantState(
              tx,
              db,
              streakLedgerId,
              callerUid,
              XP_VALUES.LOGIN_STREAK,
              today
            );
          }

          // Writes
          const acc = new XpTransactionAccumulator();
          if (streakRead) {
            awarded = acc.addGrant(
              db,
              streakLedgerId,
              callerUid,
              streakRead,
              'LOGIN_STREAK',
              today,
              { streakDays: newStreak }
            );
          }

          acc.setUserExtraFields(callerUid, {
            lastLoginDate: today,
            streakDays: newStreak,
          });

          acc.apply(tx, db);
        });

        const newBadges = await syncBadgesSafe(db, callerUid);
        return res.status(200).json({ success: true, awarded, streakDays: finalStreak, newBadges });
      }

      // ─────────────────────────────────────────────────────────────
      // GITHUB_SYNC
      // ─────────────────────────────────────────────────────────────
      case 'GITHUB_SYNC': {
        const userRef = db.collection('users').doc(callerUid);
        const userSnap = await userRef.get();
        if (!userSnap.exists) {
          return res.status(404).json({ error: 'User profile not found.' });
        }

        const userData = userSnap.data() || {};
        const { githubUsername: bodyUsername, accessToken: userAccessToken } = req.body || {};

        // Only a GitHub account linked through Firebase Auth (OAuth) is "verified".
        // A typed-in username is still saved for display, but never earns XP.
        const verifiedGitHubId = getVerifiedGitHubId(authResult);
        const knownUsername =
          (typeof bodyUsername === 'string' && bodyUsername.trim()) ||
          userData.githubProfile?.displayUsername ||
          userData.githubProfile?.username ||
          undefined;

        if (!verifiedGitHubId && !knownUsername) {
          return res.status(400).json({
            error: 'No GitHub account linked to your profile. Please connect GitHub first.',
          });
        }

        let freshProfile: any = null;
        try {
          freshProfile = await fetchServerGitHubBundle({
            githubNumericId: verifiedGitHubId || undefined,
            knownUsername: verifiedGitHubId ? undefined : knownUsername,
            userAccessToken:
              verifiedGitHubId && typeof userAccessToken === 'string' ? userAccessToken : undefined,
            previousRewardedDate: userData.lastRewardedCodingDate,
          });
        } catch (fetchErr: any) {
          console.warn('[xp-event] GitHub fetch failed during GITHUB_SYNC:', fetchErr?.message);
          return res.status(502).json({ error: 'Could not reach GitHub. Please retry shortly.' });
        }

        if (!freshProfile?.username) {
          return res.status(502).json({ error: 'Unable to retrieve GitHub profile.' });
        }

        const isVerified = Boolean(
          verifiedGitHubId && String(freshProfile.githubId || '') === verifiedGitHubId
        );
        freshProfile.isVerifiedOAuth = isVerified;

        // Coding-activity XP: only for verified accounts, once per new active day within 7 days
        const activeDate = freshProfile.lastActiveDate;
        const lastRewarded = userData.lastRewardedCodingDate;
        let eligibleForActiveXp = false;
        if (isVerified && activeDate) {
          const activeMs = new Date(activeDate).getTime();
          const sevenDaysAgo = Date.now() - 7 * 86400000;
          if (activeMs >= sevenDaysAgo && (!lastRewarded || activeDate > lastRewarded)) {
            eligibleForActiveXp = true;
          }
        }

        const connectLedgerId = `github_connect_${callerUid}`;
        const activeLedgerId = activeDate ? `github_${callerUid}_${activeDate}` : null;
        let awarded = 0;

        await db.runTransaction(async (tx) => {
          let connectRead: any = null;
          if (isVerified) {
            connectRead = await readXpGrantState(
              tx,
              db,
              connectLedgerId,
              callerUid,
              XP_VALUES.GITHUB_CONNECT,
              today,
              true // First-time GitHub connection milestone bypasses daily cap
            );
          }

          let activeRead: any = null;
          if (eligibleForActiveXp && activeLedgerId) {
            activeRead = await readXpGrantState(
              tx,
              db,
              activeLedgerId,
              callerUid,
              XP_VALUES.GITHUB_ACTIVE_DAY,
              today
            );
          }

          const acc = new XpTransactionAccumulator();
          let awardedConnect = 0;
          if (connectRead) {
            awardedConnect = acc.addGrant(
              db,
              connectLedgerId,
              callerUid,
              connectRead,
              'GITHUB_CONNECT',
              today,
              { username: freshProfile.username, githubId: verifiedGitHubId }
            );
          }

          let awardedActive = 0;
          if (activeRead && activeLedgerId) {
            awardedActive = acc.addGrant(
              db,
              activeLedgerId,
              callerUid,
              activeRead,
              'GITHUB_ACTIVE_DAY',
              today,
              { activeDate }
            );
          }
          awarded = awardedConnect + awardedActive;

          const updatePayload: Record<string, any> = {
            githubProfile: freshProfile,
            githubUsernameLower: freshProfile.username.toLowerCase(),
            githubSyncedAt: FieldValue.serverTimestamp(),
            githubVerifiedId: isVerified ? verifiedGitHubId : null,
          };

          if (awardedActive > 0 && activeDate) {
            updatePayload.lastRewardedCodingDate = activeDate;
            freshProfile.lastRewardedCodingDate = activeDate;
            updatePayload.githubProfile = freshProfile;
          }

          acc.setUserExtraFields(callerUid, updatePayload);
          acc.apply(tx, db);
        });

        const updatedUserSnap = await userRef.get();
        const updatedUserData = updatedUserSnap.data() || {};

        return res.status(200).json({
          success: true,
          awarded,
          verified: isVerified,
          profile: freshProfile,
          newTotalXp: Number(updatedUserData.xp) || 0,
          newTotalSeasonXp: Number(updatedUserData.seasonXp) || 0,
        });
      }

      // ─────────────────────────────────────────────────────────────
      // ONBOARDING_COMPLETED
      // ─────────────────────────────────────────────────────────────
      case 'ONBOARDING_COMPLETED': {
        const { displayName, department, academicLevel, interests } = req.body || {};

        if (!displayName || typeof displayName !== 'string' || displayName.trim().length < 2 || displayName.trim().length > 40) {
          return res.status(400).json({ error: 'Display name must be between 2 and 40 characters.' });
        }

        if (!department || typeof department !== 'string' || department.trim().length < 2 || department.trim().length > 60) {
          return res.status(400).json({ error: 'Department must be between 2 and 60 characters.' });
        }

        // Leaderboards group students by level, so only the canonical values are stored.
        const normalizedLevel = normalizeAcademicLevel(academicLevel);
        if (!normalizedLevel) {
          return res.status(400).json({ error: 'Valid Academic Level is required.' });
        }

        const userRef = db.collection('users').doc(callerUid);
        const userSnap = await userRef.get();
        if (!userSnap.exists) {
          return res.status(404).json({ error: 'User profile not found.' });
        }

        const ledgerId = `onboarding_${callerUid}`;
        let awarded = 0;

        await db.runTransaction(async (tx) => {
          const readState = await readXpGrantState(
            tx,
            db,
            ledgerId,
            callerUid,
            XP_VALUES.ONBOARDING_COMPLETE,
            today,
            true // Official onboarding setup bonus bypasses daily cap
          );

          const acc = new XpTransactionAccumulator();
          awarded = acc.addGrant(
            db,
            ledgerId,
            callerUid,
            readState,
            'ONBOARDING_COMPLETE',
            today
          );

          const sanitizedInterests = Array.isArray(interests)
            ? interests.filter((i) => typeof i === 'string').slice(0, 5)
            : [];

          acc.setUserExtraFields(callerUid, {
            displayName: displayName.trim(),
            department: department.trim(),
            academicLevel: normalizedLevel,
            interests: sanitizedInterests,
            onboardingCompletedAt: FieldValue.serverTimestamp(),
          });

          acc.apply(tx, db);
        });

        const updatedUserSnap = await userRef.get();
        const updatedUserData = updatedUserSnap.data() || {};
        const newTotalXp = Number(updatedUserData.xp) || 0;
        const newTotalSeasonXp = Number(updatedUserData.seasonXp) || 0;

        const newBadges = await syncBadgesSafe(db, callerUid);
        return res.status(200).json({
          success: true,
          awarded,
          onboardingCompletedAt: new Date().toISOString(),
          newTotalXp,
          newTotalSeasonXp,
          newBadges,
        });
      }

      // ─────────────────────────────────────────────────────────────
      // ONBOARDING_SKIPPED
      // ─────────────────────────────────────────────────────────────
      case 'ONBOARDING_SKIPPED': {
        const userRef = db.collection('users').doc(callerUid);
        const userSnap = await userRef.get();
        if (!userSnap.exists) {
          return res.status(404).json({ error: 'User profile not found.' });
        }

        const updates: Record<string, any> = {
          onboardingCompletedAt: FieldValue.serverTimestamp(),
        };
        const { displayName, department, academicLevel, interests } = req.body || {};
        if (typeof displayName === 'string' && displayName.trim().length >= 2) {
          updates.displayName = displayName.trim();
        }
        if (typeof department === 'string' && department.trim().length >= 2) {
          updates.department = department.trim();
        }
        // Same rule as completing onboarding: only canonical levels ("400 Level") are
        // stored, so the student shows up on their level's leaderboard and feed.
        const skippedLevel = normalizeAcademicLevel(academicLevel);
        if (skippedLevel) {
          updates.academicLevel = skippedLevel;
        }
        if (Array.isArray(interests)) {
          updates.interests = interests.filter((i: any) => typeof i === 'string').slice(0, 5);
        }

        await userRef.update(updates);
        return res.status(200).json({
          success: true,
          awarded: 0,
          onboardingCompletedAt: new Date().toISOString(),
        });
      }

      // ─────────────────────────────────────────────────────────────
      // RECONCILE_XP
      // ─────────────────────────────────────────────────────────────
      case 'RECONCILE_XP': {
        const userRef = db.collection('users').doc(callerUid);
        const userSnap = await userRef.get();
        if (!userSnap.exists) {
          return res.status(404).json({ error: 'User profile not found.' });
        }

        const userData = userSnap.data() || {};
        const existingIds = new Set<string>(
          Array.isArray(userData.xpLedgerIds) ? userData.xpLedgerIds : []
        );
        const newLedgerIds: string[] = [];
        let totalAwarded = 0;

        // 1. Check Onboarding XP (+25 XP): only once the profile is actually filled in.
        // Skipping onboarding sets onboardingCompletedAt too, so that alone doesn't count.
        const hasCompletedOnboarding = hasRewardableOnboarding(userData);
        const onboardingLedgerRef = db.collection('xpLedger').doc(`onboarding_${callerUid}`);
        const onboardingSnap = await onboardingLedgerRef.get();
        const needsOnboardingXp =
          hasCompletedOnboarding &&
          !onboardingSnap.exists &&
          !existingIds.has(`onboarding_${callerUid}`);

        // 2. Check GitHub Connection XP (+15 XP)
        // Only a verified (OAuth-linked) GitHub account earns the connection bonus
        const hasGitHub = Boolean(getVerifiedGitHubId(authResult) && userData.githubVerifiedId);
        const ghLedgerRef = db.collection('xpLedger').doc(`github_connect_${callerUid}`);
        const ghSnap = await ghLedgerRef.get();
        const needsGitHubXp =
          hasGitHub && !ghSnap.exists && !existingIds.has(`github_connect_${callerUid}`);

        // 3. Check Submitted & Approved Projects XP
        const userProjectsSnap = await db
          .collection('projects')
          .where('authorUid', '==', callerUid)
          .get();

        const pendingProjectSubmits: string[] = [];
        const pendingProjectApprovals: string[] = [];
        let needsFirstProjectXp = false;

        // Submission XP and the first-project bonus are only for approved projects.
        const approvedProjectDocs = userProjectsSnap.docs.filter((d) => {
          const data = d.data() || {};
          return data.approvalStatus === 'approved' && data.isSuspended !== true;
        });
        if (approvedProjectDocs.length > 0) {
          const firstLedgerRef = db.collection('xpLedger').doc(`first_${callerUid}`);
          const firstSnap = await firstLedgerRef.get();
          if (!firstSnap.exists && !existingIds.has(`first_${callerUid}`)) {
            needsFirstProjectXp = true;
          }

          for (const projDoc of approvedProjectDocs) {
            const projId = projDoc.id;
            const projData = projDoc.data() || {};

            const submitLedgerRef = db.collection('xpLedger').doc(`submit_${projId}`);
            const submitSnap = await submitLedgerRef.get();
            if (!submitSnap.exists && !existingIds.has(`submit_${projId}`)) {
              pendingProjectSubmits.push(projId);
            }

            if (projData.approvalStatus === 'approved') {
              const approveLedgerRef = db.collection('xpLedger').doc(`approve_${projId}`);
              const approveSnap = await approveLedgerRef.get();
              if (!approveSnap.exists && !existingIds.has(`approve_${projId}`)) {
                pendingProjectApprovals.push(projId);
              }
            }
          }
        }

        // 4. Check Lit Club Writings
        const userWritingsSnap = await db
          .collection('writings')
          .where('authorUid', '==', callerUid)
          .get();

        const pendingWritingSubmits: string[] = [];
        const pendingWritingApprovals: string[] = [];

        for (const writingDoc of userWritingsSnap.docs) {
          const writingId = writingDoc.id;
          const writingData = writingDoc.data() || {};
          // Submission XP is only for approved, non-suspended writings.
          if (writingData.approvalStatus !== 'approved' || writingData.isSuspended === true) continue;

          const [submitSnap, wsubmitSnap] = await Promise.all([
            db.collection('xpLedger').doc(`submit_writing_${writingId}`).get(),
            db.collection('xpLedger').doc(`wsubmit_${writingId}`).get(),
          ]);
          if (
            !submitSnap.exists &&
            !wsubmitSnap.exists &&
            !existingIds.has(`submit_writing_${writingId}`) &&
            !existingIds.has(`wsubmit_${writingId}`)
          ) {
            pendingWritingSubmits.push(writingId);
          }

          if (writingData.approvalStatus === 'approved') {
            const [approveSnap, wapproveSnap] = await Promise.all([
              db.collection('xpLedger').doc(`approve_writing_${writingId}`).get(),
              db.collection('xpLedger').doc(`wapprove_${writingId}`).get(),
            ]);
            if (
              !approveSnap.exists &&
              !wapproveSnap.exists &&
              !existingIds.has(`approve_writing_${writingId}`) &&
              !existingIds.has(`wapprove_${writingId}`)
            ) {
              pendingWritingApprovals.push(writingId);
            }
          }
        }

        // Quests are NOT reconciled here: quest XP is only granted by /api/quest-check
        // after the grader passes. Lost XP is never "healed" from derived totals either,
        // because that would silently undo admin deductions.
        const currentXp = Number(userData.xp) || 0;
        const currentSeasonXp = Number(userData.seasonXp) || 0;

        // If nothing needs reconciling, return immediately
        if (
          !needsOnboardingXp &&
          !needsGitHubXp &&
          !needsFirstProjectXp &&
          pendingProjectSubmits.length === 0 &&
          pendingProjectApprovals.length === 0 &&
          pendingWritingSubmits.length === 0 &&
          pendingWritingApprovals.length === 0
        ) {
          // Reconcile runs on sign-in: a good moment to catch up on badges too.
          const newBadges = await syncBadgesSafe(db, callerUid);
          return res.status(200).json({
            success: true,
            awarded: 0,
            reconciled: false,
            newTotalXp: currentXp,
            newTotalSeasonXp: currentSeasonXp,
            newBadges,
          });
        }

        // Grant all missing XP in one atomic batch. Ledger entries are *created*, not
        // set: if another request (e.g. a second tab signing in at the same moment)
        // already recorded one, the whole batch fails instead of paying twice.
        const writes = db.batch();
        const batch = {
          set: (ref: FirebaseFirestore.DocumentReference, data: FirebaseFirestore.DocumentData) => writes.create(ref, data),
          update: (ref: FirebaseFirestore.DocumentReference, data: Record<string, any>) => writes.update(ref, data),
        };
        const userUpdates: Record<string, any> = {};

        if (needsOnboardingXp) {
          const amount = XP_VALUES.ONBOARDING_COMPLETE;
          totalAwarded += amount;
          newLedgerIds.push(`onboarding_${callerUid}`);
          batch.set(onboardingLedgerRef, {
            userId: callerUid,
            amount,
            reason: 'ONBOARDING_COMPLETE',
            meta: { reconciled: true },
            createdAt: FieldValue.serverTimestamp(),
          });
          if (!userData.onboardingCompletedAt) {
            userUpdates.onboardingCompletedAt = FieldValue.serverTimestamp();
          }
        }

        if (needsGitHubXp) {
          const amount = XP_VALUES.GITHUB_CONNECT;
          totalAwarded += amount;
          newLedgerIds.push(`github_connect_${callerUid}`);
          batch.set(ghLedgerRef, {
            userId: callerUid,
            amount,
            reason: 'GITHUB_CONNECT',
            meta: {
              username: userData.githubProfile?.username || userData.githubUsernameLower || '',
              reconciled: true,
            },
            createdAt: FieldValue.serverTimestamp(),
          });
        }

        if (needsFirstProjectXp) {
          const amount = XP_VALUES.FIRST_PROJECT;
          totalAwarded += amount;
          newLedgerIds.push(`first_${callerUid}`);
          const firstLedgerRef = db.collection('xpLedger').doc(`first_${callerUid}`);
          batch.set(firstLedgerRef, {
            userId: callerUid,
            amount,
            reason: 'FIRST_PROJECT',
            meta: { reconciled: true },
            createdAt: FieldValue.serverTimestamp(),
          });
        }

        for (const projId of pendingProjectSubmits) {
          const amount = XP_VALUES.SUBMIT_PROJECT;
          totalAwarded += amount;
          newLedgerIds.push(`submit_${projId}`);
          const ledgerRef = db.collection('xpLedger').doc(`submit_${projId}`);
          batch.set(ledgerRef, {
            userId: callerUid,
            amount,
            reason: 'SUBMIT_PROJECT',
            meta: { projectId: projId, reconciled: true },
            createdAt: FieldValue.serverTimestamp(),
          });
        }

        for (const projId of pendingProjectApprovals) {
          const amount = XP_VALUES.PROJECT_APPROVED;
          totalAwarded += amount;
          newLedgerIds.push(`approve_${projId}`);
          const ledgerRef = db.collection('xpLedger').doc(`approve_${projId}`);
          batch.set(ledgerRef, {
            userId: callerUid,
            amount,
            reason: 'PROJECT_APPROVED',
            meta: { projectId: projId, reconciled: true },
            createdAt: FieldValue.serverTimestamp(),
          });
        }

        for (const writingId of pendingWritingSubmits) {
          const amount = XP_VALUES.SUBMIT_PROJECT;
          totalAwarded += amount;
          newLedgerIds.push(`wsubmit_${writingId}`);
          const ledgerRef = db.collection('xpLedger').doc(`wsubmit_${writingId}`);
          batch.set(ledgerRef, {
            userId: callerUid,
            amount,
            reason: 'SUBMIT_WRITING',
            meta: { writingId, reconciled: true },
            createdAt: FieldValue.serverTimestamp(),
          });
        }

        for (const writingId of pendingWritingApprovals) {
          const amount = XP_VALUES.PROJECT_APPROVED;
          totalAwarded += amount;
          newLedgerIds.push(`wapprove_${writingId}`);
          const ledgerRef = db.collection('xpLedger').doc(`wapprove_${writingId}`);
          batch.set(ledgerRef, {
            userId: callerUid,
            amount,
            reason: 'WRITING_APPROVED',
            meta: { writingId, reconciled: true },
            createdAt: FieldValue.serverTimestamp(),
          });
        }

        if (totalAwarded > 0) {
          userUpdates.xp = FieldValue.increment(totalAwarded);
          userUpdates.seasonXp = FieldValue.increment(totalAwarded);
        }
        if (newLedgerIds.length > 0) {
          userUpdates.xpLedgerIds = FieldValue.arrayUnion(...newLedgerIds);
        }

        if (Object.keys(userUpdates).length > 0) {
          batch.update(userRef, userUpdates);
        }

        try {
          await writes.commit();
        } catch (err: any) {
          // gRPC 6 = ALREADY_EXISTS: a concurrent reconcile got there first and paid it.
          if (err?.code === 6 || /already exists/i.test(String(err?.message))) {
            const fresh = (await userRef.get()).data() || {};
            return res.status(200).json({
              success: true,
              awarded: 0,
              reconciled: false,
              reason: 'ALREADY_RECONCILED',
              newTotalXp: Number(fresh.xp) || 0,
              newTotalSeasonXp: Number(fresh.seasonXp) || 0,
            });
          }
          throw err;
        }

        const finalXp = currentXp + totalAwarded;
        const finalSeasonXp = currentSeasonXp + totalAwarded;

        const newBadges = await syncBadgesSafe(db, callerUid);
        return res.status(200).json({
          success: true,
          awarded: totalAwarded,
          reconciled: true,
          newTotalXp: finalXp,
          newTotalSeasonXp: finalSeasonXp,
          newBadges,
        });
      }

      // ─────────────────────────────────────────────────────────────
      // PROJECT_UPDATE_POSTED / PROJECT_STATUS_CHANGED
      // No XP: posts the update or new stage into the project's Discord forum thread.
      // Only the author or an admin, only for approved, live projects, and each update
      // or stage is posted once however often the client reports it.
      // ─────────────────────────────────────────────────────────────
      case 'PROJECT_UPDATE_POSTED':
      case 'PROJECT_STATUS_CHANGED': {
        const updateId = req.body?.updateId;
        if (!projectId || typeof projectId !== 'string') {
          return res.status(400).json({ error: 'projectId is required.' });
        }
        if (type === 'PROJECT_UPDATE_POSTED' && (!updateId || typeof updateId !== 'string')) {
          return res.status(400).json({ error: 'updateId is required.' });
        }

        const projectSnap = await db.collection('projects').doc(projectId).get();
        if (!projectSnap.exists) return res.status(404).json({ error: 'Project not found.' });
        const project = projectSnap.data() || {};

        if (project.authorUid !== callerUid) {
          const callerDoc = await db.collection('users').doc(callerUid).get();
          if (callerDoc.data()?.isAdmin !== true) {
            return res.status(403).json({ error: 'Only the project author or an admin can do this.' });
          }
        }
        const tag = `[discord-thread] ${type} project=${projectId}:`;
        if (project.approvalStatus !== 'approved' || project.isSuspended) {
          console.log(tag, 'skipped, project is not approved or is suspended');
          return res.status(200).json({ success: true, awarded: 0, reason: 'NOT_PUBLIC' });
        }

        // Claim the post first so retries and repeats can't post it twice
        const threadRef = db.collection('discordThreads').doc(projectId);
        const claimKey = type === 'PROJECT_UPDATE_POSTED' ? `update:${updateId}` : `status:${project.status}`;
        const claimed = await db.runTransaction(async (tx: any) => {
          const snap = await tx.get(threadRef);
          const data = snap.exists ? snap.data() || {} : {};
          if (type === 'PROJECT_UPDATE_POSTED') {
            if ((data.postedUpdateIds || []).includes(updateId)) return false;
            tx.set(threadRef, { postedUpdateIds: FieldValue.arrayUnion(updateId) }, { merge: true });
          } else {
            // The client reports only real changes; skip a stage that was already posted
            if (data.lastStatus === project.status) return false;
            tx.set(threadRef, { lastStatus: project.status || null }, { merge: true });
          }
          return true;
        });
        if (!claimed) {
          console.log(tag, 'skipped, already posted', claimKey);
          return res.status(200).json({ success: true, awarded: 0, reason: 'ALREADY_POSTED', claimKey });
        }

        const authorSnap = project.authorUid ? await db.collection('users').doc(project.authorUid).get() : null;
        const author = authorSnap?.data() || {};
        const title = String(project.title || 'Untitled project');
        let discord: Awaited<ReturnType<typeof postToProjectThread>> = 'failed';
        const intro: DiscordEvent = {
          kind: 'project_approved',
          title,
          slug: project.slug || null,
          projectId,
          author: String(author.displayName || project.displayName || project.studentName || 'A student'),
          authorHandle: author.handle || null,
          description: typeof project.description === 'string' ? project.description : undefined,
        };

        if (type === 'PROJECT_UPDATE_POSTED') {
          const update = (Array.isArray(project.updates) ? project.updates : []).find((u: any) => u?.id === updateId);
          if (!update) {
            console.warn(tag, 'update', updateId, 'not found on the project');
            return res.status(404).json({ error: 'Update not found.' });
          }
          discord = await postToProjectThread(
            db,
            {
              kind: 'project_update',
              title,
              slug: project.slug || null,
              projectId,
              milestone: update.milestone || null,
              content: String(update.content || ''),
              imageUrl: update.imageUrl || null,
            },
            intro
          );
        } else {
          discord = await postToProjectThread(
            db,
            {
              kind: 'project_status',
              title,
              slug: project.slug || null,
              projectId,
              statusLabel: STATUS_LABELS[project.status] || String(project.status || ''),
            },
            intro
          );
        }
        // Lets a failed post be retried, and tells the client what happened
        if (discord !== 'posted-in-thread' && discord !== 'created-thread') {
          await threadRef.set(
            type === 'PROJECT_UPDATE_POSTED'
              ? { postedUpdateIds: FieldValue.arrayRemove(updateId) }
              : { lastStatus: null },
            { merge: true }
          );
        }
        return res.status(200).json({ success: true, awarded: 0, discord });
      }

      default:
        return res.status(400).json({ error: `Unknown event type: ${type}` });
    }
  } catch (err: any) {
    console.error('[xp-event] Processing error:', err);
    return res.status(500).json({ error: 'XP event could not be processed. Please retry.' });
  }
}
