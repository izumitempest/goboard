import { describe, it, beforeAll, afterAll, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  collectionGroup,
  getDocs,
  query,
  where,
  serverTimestamp,
  increment,
  arrayUnion,
  Timestamp,
  writeBatch,
} from 'firebase/firestore';

// Runs against the Firestore emulator: `npm run test:rules`

let env: RulesTestEnvironment;

const ALICE = 'alice';
const BOB = 'bob';
const ADMIN = 'admin-user';

const basePublicProfile = (uid: string, extra: Record<string, unknown> = {}) => ({
  uid,
  displayName: 'Student',
  photoURL: null,
  xp: 120,
  seasonXp: 120,
  streakDays: 2,
  lastLoginDate: '2026-12-01',
  commentXpToday: 0,
  lastCommentXpDate: '',
  isAdmin: false,
  hasEditedDisplayName: false,
  goCoins: 0,
  totalGoCoinsEarned: 0,
  verificationStatus: 'none',
  bannerPreset: 'gradient-blue',
  bannerUrl: null,
  bannerCustomGradient: null,
  bio: '',
  department: 'Computer Science',
  academicLevel: '200 Level',
  accentColor: '#1e3a8a',
  githubProfile: null,
  githubUsernameLower: null,
  interests: [],
  completedQuests: ['quest_1_baby_steps'],
  xpLedgerIds: ['onboarding_alice'],
  onboardingCompletedAt: '2026-11-01T00:00:00.000Z',
  ...extra,
});

const as = (uid: string, email = `${uid}@example.com`) =>
  env.authenticatedContext(uid, { email }).firestore();
const anon = () => env.unauthenticatedContext().firestore();

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-goboard',
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
  });
});

afterAll(async () => {
  await env?.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'users', ALICE), basePublicProfile(ALICE));
    await setDoc(doc(db, 'users', BOB), basePublicProfile(BOB));
    await setDoc(doc(db, 'users', ADMIN), basePublicProfile(ADMIN, { isAdmin: true }));
    await setDoc(doc(db, 'users', ALICE, 'private', 'details'), {
      email: 'alice@example.com',
      bankDetails: { bankName: 'Bank', accountNumber: '0123456789', accountName: 'Alice' },
      studentIdCardUrl: 'https://res.cloudinary.com/x/id.jpg',
    });
    await setDoc(doc(db, 'xpLedger', 'onboarding_alice'), { userId: ALICE, amount: 25, reason: 'ONBOARDING_COMPLETE' });
    await setDoc(doc(db, 'projects', 'p1'), {
      authorUid: BOB,
      title: 'Bob project',
      approvalStatus: 'approved',
      likes: 0,
      comments: [],
      updates: [],
      xpMilestonesAwarded: [],
    });
  });
});

describe('public profile', () => {
  it('is readable by anyone (public fields only)', async () => {
    await assertSucceeds(getDoc(doc(anon(), 'users', ALICE)));
  });

  it('owner can edit allowed fields', async () => {
    await assertSucceeds(updateDoc(doc(as(ALICE), 'users', ALICE), { bio: 'Hello', accentColor: '#000000' }));
  });
});

describe('XP and progress fields are server-only', () => {
  const forbiddenOwnerWrites: Record<string, unknown>[] = [
    { xp: 9999, seasonXp: 9999 },
    { xp: increment(50), seasonXp: increment(50) },
    { completedQuests: arrayUnion('quest_2_shell_basics') },
    { xpLedgerIds: [] },
    { streakDays: 99 },
    { lastLoginDate: '2030-01-01' },
    { lastRewardedCodingDate: '2020-01-01' },
    { onboardingCompletedAt: null },
    { githubVerifiedId: '12345' },
    { goCoins: 500 },
    { isAdmin: true },
    { joinedAt: '2020-01-01' },
    { email: 'leak@example.com' },
    { bankDetails: { bankName: 'x', accountNumber: '1', accountName: 'y' } },
  ];

  for (const update of forbiddenOwnerWrites) {
    it(`owner cannot write ${Object.keys(update).join(', ')}`, async () => {
      await assertFails(updateDoc(doc(as(ALICE), 'users', ALICE), update));
    });
  }

  it('another user cannot add XP to someone else (old cross-user rule removed)', async () => {
    await assertFails(updateDoc(doc(as(BOB), 'users', ALICE), { xp: 150, seasonXp: 150 }));
  });

  it('another user cannot edit someone else at all', async () => {
    await assertFails(updateDoc(doc(as(BOB), 'users', ALICE), { bio: 'pwned' }));
  });

  it('admin can still edit XP', async () => {
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'users', ALICE), { xp: 200, seasonXp: 200 }));
  });
});

describe('display name', () => {
  it('can be edited exactly once after onboarding', async () => {
    const db = as(ALICE);
    await assertSucceeds(
      updateDoc(doc(db, 'users', ALICE), { displayName: 'Alice A', hasEditedDisplayName: true })
    );
    await assertFails(updateDoc(doc(db, 'users', ALICE), { displayName: 'Alice B' }));
  });

  it('cannot be changed without flipping the one-time flag', async () => {
    await assertFails(updateDoc(doc(as(ALICE), 'users', ALICE), { displayName: 'Sneaky' }));
  });
});

describe('student verification status', () => {
  it('owner can move to pending but not self-verify', async () => {
    const db = as(ALICE);
    await assertSucceeds(updateDoc(doc(db, 'users', ALICE), { verificationStatus: 'pending' }));
    await assertFails(updateDoc(doc(db, 'users', ALICE), { verificationStatus: 'verified' }));
  });
});

describe('profile creation', () => {
  const fresh = (uid: string, extra: Record<string, unknown> = {}) => {
    const { completedQuests, xpLedgerIds, onboardingCompletedAt, ...rest } = basePublicProfile(uid, {
      xp: 0,
      seasonXp: 0,
      streakDays: 0,
      lastLoginDate: '',
      department: '',
      academicLevel: '',
    });
    return { ...rest, joinedAt: serverTimestamp(), ...extra };
  };

  it('allows a clean new profile', async () => {
    await assertSucceeds(setDoc(doc(as('newbie'), 'users', 'newbie'), fresh('newbie')));
  });

  it('rejects starting with XP, admin, quests or email on the public doc', async () => {
    const db = as('newbie');
    await assertFails(setDoc(doc(db, 'users', 'newbie'), fresh('newbie', { xp: 500, seasonXp: 500 })));
    await assertFails(setDoc(doc(db, 'users', 'newbie'), fresh('newbie', { isAdmin: true })));
    await assertFails(setDoc(doc(db, 'users', 'newbie'), fresh('newbie', { completedQuests: ['quest_1_baby_steps'] })));
    await assertFails(setDoc(doc(db, 'users', 'newbie'), fresh('newbie', { email: 'newbie@example.com' })));
  });

  it('rejects creating someone else profile', async () => {
    await assertFails(setDoc(doc(as(BOB), 'users', 'newbie'), fresh('newbie')));
  });
});

describe('private details', () => {
  const privateRef = (db: ReturnType<typeof as>, uid = ALICE) => doc(db, 'users', uid, 'private', 'details');

  it('cannot be read by anonymous users or other students', async () => {
    await assertFails(getDoc(privateRef(anon())));
    await assertFails(getDoc(privateRef(as(BOB))));
  });

  it('can be read by the owner and admins', async () => {
    await assertSucceeds(getDoc(privateRef(as(ALICE))));
    await assertSucceeds(getDoc(privateRef(as(ADMIN))));
  });

  it('admins can list all private details (payday and verification queues)', async () => {
    await assertSucceeds(getDocs(collectionGroup(as(ADMIN), 'private')));
    await assertFails(getDocs(collectionGroup(as(BOB), 'private')));
  });

  it('owner can save bank details and an ID card link', async () => {
    await assertSucceeds(
      setDoc(
        privateRef(as(ALICE)),
        {
          bankDetails: { bankName: 'New Bank', accountNumber: '1111111111', accountName: 'Alice' },
          studentIdCardUrl: 'https://res.cloudinary.com/x/new.jpg',
          verificationRejectionReason: null,
        },
        { merge: true }
      )
    );
  });

  it('owner cannot set someone else email or a rejection reason', async () => {
    await assertFails(setDoc(privateRef(as(ALICE)), { email: 'someone-else@example.com' }, { merge: true }));
    await assertFails(setDoc(privateRef(as(ALICE)), { verificationRejectionReason: 'I approve myself' }, { merge: true }));
  });

  it('owner can create their own private doc with their own email', async () => {
    await assertSucceeds(setDoc(privateRef(as(BOB), BOB), { email: 'bob@example.com' }, { merge: true }));
  });

  it('other students cannot write it', async () => {
    await assertFails(setDoc(privateRef(as(BOB)), { bankDetails: { bankName: 'x' } }, { merge: true }));
  });

  it('only the details doc id is writable by the owner', async () => {
    await assertFails(setDoc(doc(as(ALICE), 'users', ALICE, 'private', 'other'), { email: 'alice@example.com' }));
  });
});

describe('XP ledger', () => {
  it('clients cannot create or forge ledger entries', async () => {
    await assertFails(
      setDoc(doc(as(ALICE), 'xpLedger', 'github_connect_alice'), {
        userId: ALICE,
        amount: 15,
        reason: 'GITHUB_CONNECT',
      })
    );
    // Old hole: pre-creating another user's ledger id to block their XP
    await assertFails(
      setDoc(doc(as(ALICE), 'xpLedger', 'github_connect_bob'), { userId: BOB, amount: 1, reason: 'x' })
    );
  });

  it('clients cannot write daily XP totals', async () => {
    await assertFails(setDoc(doc(as(ALICE), 'xpDaily', 'alice_2026-12-08'), { userId: ALICE, total: 0 }));
  });

  it('users can read their own ledger entries but not others', async () => {
    await assertSucceeds(getDoc(doc(as(ALICE), 'xpLedger', 'onboarding_alice')));
    await assertFails(getDoc(doc(as(BOB), 'xpLedger', 'onboarding_alice')));
  });

  it('ledger entries cannot be deleted', async () => {
    await assertFails(deleteDoc(doc(as(ALICE), 'xpLedger', 'onboarding_alice')));
  });
});

describe('project votes', () => {
  it('voters cannot touch xpMilestonesAwarded (server-only)', async () => {
    const db = as(ALICE);
    await assertFails(
      updateDoc(doc(db, 'projects', 'p1'), { likes: 1, xpMilestonesAwarded: [10, 50] })
    );
  });
});

describe('project rejection and resubmit', () => {
  const seedRejected = async (extra: Record<string, unknown> = {}) => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'projects', 'p2'), {
        authorUid: ALICE,
        title: 'Alice project',
        approvalStatus: 'rejected',
        rejectionReason: 'Repo is private.',
        rejectionCode: 'repo_unreachable',
        likes: 0,
        comments: [],
        updates: [],
        ...extra,
      });
    });
  };

  it('author can resubmit a rejected project', async () => {
    await seedRejected();
    await assertSucceeds(
      updateDoc(doc(as(ALICE), 'projects', 'p2'), {
        approvalStatus: 'pending',
        resubmittedAt: new Date().toISOString(),
      })
    );
  });

  it('author cannot self-approve', async () => {
    await seedRejected();
    await assertFails(
      updateDoc(doc(as(ALICE), 'projects', 'p2'), { approvalStatus: 'approved' })
    );
  });

  it('author cannot erase the rejection reason', async () => {
    await seedRejected();
    await assertFails(
      updateDoc(doc(as(ALICE), 'projects', 'p2'), { rejectionReason: '' })
    );
  });

  it('suspended projects cannot be resubmitted', async () => {
    await seedRejected({ isSuspended: true });
    await assertFails(
      updateDoc(doc(as(ALICE), 'projects', 'p2'), {
        approvalStatus: 'pending',
        resubmittedAt: new Date().toISOString(),
      })
    );
  });

  it('other users cannot resubmit someone else\'s project', async () => {
    await seedRejected();
    await assertFails(
      updateDoc(doc(as(BOB), 'projects', 'p2'), {
        approvalStatus: 'pending',
        resubmittedAt: new Date().toISOString(),
      })
    );
  });

  it('approved projects cannot be flipped to pending by the author', async () => {
    await assertFails(
      updateDoc(doc(as(BOB), 'projects', 'p1'), {
        approvalStatus: 'pending',
        resubmittedAt: new Date().toISOString(),
      })
    );
  });
});

describe('handles', () => {
  it('anyone can look up a handle', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'handles', 'alice'), { uid: ALICE });
    });
    await assertSucceeds(getDoc(doc(anon(), 'handles', 'alice')));
  });

  it('clients cannot create or take over handles', async () => {
    await assertFails(setDoc(doc(as(ALICE), 'handles', 'alice'), { uid: ALICE }));
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'handles', 'bob'), { uid: BOB });
    });
    await assertFails(updateDoc(doc(as(ALICE), 'handles', 'bob'), { uid: ALICE }));
    await assertFails(deleteDoc(doc(as(BOB), 'handles', 'bob')));
  });

  it('owners cannot set their own handle fields directly', async () => {
    await assertFails(updateDoc(doc(as(ALICE), 'users', ALICE), { handle: 'alice' }));
    await assertFails(updateDoc(doc(as(ALICE), 'users', ALICE), { handleLocked: false }));
  });
});

describe('academic level and badges', () => {
  it('accepts canonical levels and rejects free text', async () => {
    await assertSucceeds(updateDoc(doc(as(ALICE), 'users', ALICE), { academicLevel: '300 Level' }));
    await assertFails(updateDoc(doc(as(ALICE), 'users', ALICE), { academicLevel: '300L' }));
    await assertFails(updateDoc(doc(as(ALICE), 'users', ALICE), { academicLevel: 'Year 3' }));
  });

  it('a legacy level does not block other edits', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), 'users', ALICE), { academicLevel: '100L' });
    });
    await assertSucceeds(updateDoc(doc(as(ALICE), 'users', ALICE), { bio: 'Hello' }));
  });

  it('owners cannot award themselves badges', async () => {
    await assertFails(
      updateDoc(doc(as(ALICE), 'users', ALICE), { badges: [{ id: 'pioneer', awardedAt: '2026-12-08' }] })
    );
  });

  it('pioneers are public and server-written', async () => {
    await assertSucceeds(getDoc(doc(anon(), 'pioneers', '100_level')));
    await assertFails(setDoc(doc(as(ALICE), 'pioneers', '100_level'), { uid: ALICE }));
  });
});

// ── Campaigns ──

const DAY = 24 * 60 * 60 * 1000;
const campaignDoc = (over: Record<string, unknown> = {}) => ({
  slug: 'break-build',
  season: 1,
  title: 'Break Build',
  tagline: 'Build something over the break',
  briefMarkdown: '## Brief',
  rubric: [{ label: 'UX', points: 100 }],
  rewards: [],
  minXp: 100,
  teamMode: 'solo_or_duo',
  linkLabel: 'Demo link',
  minReadmeWords: 80,
  status: 'open',
  opensAt: Timestamp.fromMillis(Date.now() - DAY),
  closesAt: Timestamp.fromMillis(Date.now() + 7 * DAY),
  judgingEndsAt: Timestamp.fromMillis(Date.now() + 14 * DAY),
  ...over,
});

const entry = (uid: string, over: Record<string, unknown> = {}) => ({
  campaignId: 'break-build',
  authorUid: uid,
  displayName: 'Student',
  teamSize: 'solo',
  repoUrl: 'https://github.com/a/b',
  figmaUrl: 'https://example.com',
  pitchSummary: 'A pitch that is long enough to count.',
  screenshots: [],
  likes: 0,
  votedUserIds: [],
  status: 'pending',
  createdAt: serverTimestamp(),
  ...over,
});

async function seedCampaign(over: Record<string, unknown> = {}) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'campaigns', 'break-build'), campaignDoc(over));
  });
}

describe('campaigns', () => {
  it('students see published campaigns but not drafts', async () => {
    await seedCampaign();
    await assertSucceeds(getDoc(doc(anon(), 'campaigns', 'break-build')));
    await seedCampaign({ status: 'draft' });
    await assertFails(getDoc(doc(as(ALICE), 'campaigns', 'break-build')));
    await assertSucceeds(getDoc(doc(as(ADMIN), 'campaigns', 'break-build')));
  });

  it('only admins write campaigns, and published ones need dates', async () => {
    await assertFails(setDoc(doc(as(ALICE), 'campaigns', 'break-build'), campaignDoc()));
    await assertSucceeds(setDoc(doc(as(ADMIN), 'campaigns', 'break-build'), campaignDoc()));
    await assertSucceeds(
      setDoc(doc(as(ADMIN), 'campaigns', 'draft-one'), campaignDoc({ slug: 'draft-one', status: 'draft', opensAt: null, closesAt: null, judgingEndsAt: null }))
    );
    await assertFails(
      setDoc(doc(as(ADMIN), 'campaigns', 'bad-dates'), campaignDoc({ slug: 'bad-dates', opensAt: null }))
    );
    await assertFails(
      setDoc(
        doc(as(ADMIN), 'campaigns', 'backwards'),
        campaignDoc({ slug: 'backwards', closesAt: Timestamp.fromMillis(Date.now() - 2 * DAY) })
      )
    );
  });

  it('accepts entries only while the campaign is open', async () => {
    await seedCampaign();
    await assertSucceeds(setDoc(doc(as(ALICE), 'campaignSubmissions', 's1'), entry(ALICE)));

    await seedCampaign({ opensAt: Timestamp.fromMillis(Date.now() - 2 * DAY), closesAt: Timestamp.fromMillis(Date.now() - 1000) });
    await assertFails(setDoc(doc(as(BOB), 'campaignSubmissions', 's2'), entry(BOB)));

    await seedCampaign({ status: 'judging' });
    await assertFails(setDoc(doc(as(BOB), 'campaignSubmissions', 's3'), entry(BOB)));
  });

  it('enforces the campaign XP and team rules', async () => {
    await seedCampaign({ minXp: 500 });
    await assertFails(setDoc(doc(as(ALICE), 'campaignSubmissions', 's1'), entry(ALICE)));

    await seedCampaign({ teamMode: 'solo' });
    await assertFails(setDoc(doc(as(ALICE), 'campaignSubmissions', 's2'), entry(ALICE, { teamSize: 'duo' })));
    await assertSucceeds(setDoc(doc(as(ALICE), 'campaignSubmissions', 's3'), entry(ALICE)));
  });

  it('admins can delete draft or archived campaigns, never live ones', async () => {
    await seedCampaign();
    await assertFails(deleteDoc(doc(as(ADMIN), 'campaigns', 'break-build')));
    await seedCampaign({ status: 'archived' });
    await assertFails(deleteDoc(doc(as(ALICE), 'campaigns', 'break-build')));
    await assertSucceeds(deleteDoc(doc(as(ADMIN), 'campaigns', 'break-build')));
    await seedCampaign({ status: 'draft' });
    await assertSucceeds(deleteDoc(doc(as(ADMIN), 'campaigns', 'break-build')));
  });

  it('rejects entries for campaigns that do not exist', async () => {
    await assertFails(setDoc(doc(as(ALICE), 'campaignSubmissions', 's1'), entry(ALICE, { campaignId: 'missing' })));
  });

  it('locks voting once entries close', async () => {
    await seedCampaign();
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'campaignSubmissions', 's1'), { ...entry(BOB), status: 'approved', createdAt: 'x' });
    });
    await assertSucceeds(
      updateDoc(doc(as(ALICE), 'campaignSubmissions', 's1'), { likes: 1, votedUserIds: arrayUnion(ALICE) })
    );

    await seedCampaign({ status: 'judging' });
    await assertFails(
      updateDoc(doc(as('carol'), 'campaignSubmissions', 's1'), { likes: 2, votedUserIds: arrayUnion('carol') })
    );
  });
});

describe('visit analytics', () => {
  it('daily totals are public and server-written; sessions are private', async () => {
    await assertSucceeds(getDoc(doc(anon(), 'analyticsDaily', '2026-12-08')));
    await assertFails(setDoc(doc(as(ALICE), 'analyticsDaily', '2026-12-08'), { visits: 999 }));
    await assertFails(getDoc(doc(anon(), 'analyticsSessions', '2026-12-08_abc')));
    await assertFails(setDoc(doc(as(ALICE), 'analyticsSessions', '2026-12-08_abc'), { count: 0 }));
  });
});

describe('collaboration requests', () => {
  const req = (from: string) => ({
    type: 'collab_request',
    userId: BOB,
    triggerUid: from,
    triggerDisplayName: 'Student',
    projectId: 'p1',
    projectTitle: 'Bob project',
    message: 'wants to collaborate',
    previewText: '',
    viewedAt: null,
    link: { type: 'user', id: from },
    createdAt: '2026-12-08T00:00:00.000Z',
    expiresAt: '2026-12-15T00:00:00.000Z',
  });

  it('one request per student per project', async () => {
    const ref = doc(as(ALICE), 'users', BOB, 'notifications', `collab_p1_${ALICE}`);
    await assertSucceeds(setDoc(ref, req(ALICE)));
    await assertFails(setDoc(ref, { ...req(ALICE), message: 'again' }));
  });

  it("can't be sent in someone else's name", async () => {
    await assertFails(setDoc(doc(as(ALICE), 'users', BOB, 'notifications', 'collab_p1_carol'), req('carol')));
  });
});

describe('favourites (also the project watcher list)', () => {
  const fav = (projectId: string) => ({ addedAt: serverTimestamp(), projectId });

  it('owners add and remove their own favourites', async () => {
    const ref = doc(as(ALICE), 'users', ALICE, 'favorites', 'p1');
    await assertSucceeds(setDoc(ref, fav('p1')));
    await assertSucceeds(deleteDoc(ref));
  });

  it("can't favourite for someone else", async () => {
    await assertFails(setDoc(doc(as(ALICE), 'users', BOB, 'favorites', 'p1'), fav('p1')));
  });

  it('projectId must match the favourite and no other fields are allowed', async () => {
    await assertFails(setDoc(doc(as(ALICE), 'users', ALICE, 'favorites', 'p1'), fav('p2')));
    await assertFails(setDoc(doc(as(ALICE), 'users', ALICE, 'favorites', 'p1'), { ...fav('p1'), note: 'x' }));
  });

  it('older favourites can have projectId added', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users', ALICE, 'favorites', 'p1'), { addedAt: Timestamp.now() });
    });
    await assertSucceeds(updateDoc(doc(as(ALICE), 'users', ALICE, 'favorites', 'p1'), { projectId: 'p1' }));
  });

  it('signed-in users can find who watches a project; signed-out visitors cannot', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users', ALICE, 'favorites', 'p1'), { addedAt: Timestamp.now(), projectId: 'p1' });
    });
    await assertSucceeds(getDocs(query(collectionGroup(as(BOB), 'favorites'), where('projectId', '==', 'p1'))));
    await assertSucceeds(getDoc(doc(as(BOB), 'users', ALICE, 'favorites', 'p1')));
    await assertFails(getDocs(query(collectionGroup(anon(), 'favorites'), where('projectId', '==', 'p1'))));
  });

  it('watchers can be notified by the person posting the update', async () => {
    const note = {
      type: 'project_update',
      userId: ALICE,
      triggerUid: BOB,
      triggerDisplayName: 'Bob',
      projectId: 'p1',
      projectTitle: 'Bob project',
      message: 'Bob project posted an update',
      previewText: '',
      viewedAt: null,
      link: { type: 'project', id: 'p1' },
      createdAt: '2026-12-11T00:00:00.000Z',
      expiresAt: '2026-12-18T00:00:00.000Z',
    };
    await assertSucceeds(setDoc(doc(as(BOB), 'users', ALICE, 'notifications', 'n1'), note));
    await assertFails(setDoc(doc(as(BOB), 'users', ALICE, 'notifications', 'n2'), { ...note, triggerUid: 'carol' }));
  });
});

describe('Discord thread records', () => {
  it('are server-only', async () => {
    await assertFails(getDoc(doc(as(ALICE), 'discordThreads', 'p1')));
    await assertFails(setDoc(doc(as(ALICE), 'discordThreads', 'p1'), { threadId: 'x' }));
  });

  it('commit summary state is server-only too', async () => {
    await assertFails(getDoc(doc(as(ALICE), 'commitDigests', 'p1')));
    await assertFails(setDoc(doc(as(ALICE), 'commitDigests', 'p1'), { lastCheckedAt: '2026-01-01' }));
  });
});

describe('self-votes', () => {
  const seedOwned = async () =>
    env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'projects', 'p-alice'), {
        authorUid: ALICE,
        title: 'Alice project',
        approvalStatus: 'approved',
        likes: 0,
        comments: [],
        updates: [],
        xpMilestonesAwarded: [],
      });
      await setDoc(doc(db, 'writings', 'w-alice'), {
        authorUid: ALICE,
        title: 'Alice story',
        body: 'text',
        genre: 'poem',
        displayName: 'Alice',
        likes: 0,
        comments: [],
        approvalStatus: 'approved',
        datePosted: '2026-01-01T00:00:00.000Z',
      });
    });

  it('an author cannot upvote their own project', async () => {
    await seedOwned();
    await assertFails(
      setDoc(doc(as(ALICE), 'votes', `${ALICE}_p-alice`), {
        userId: ALICE,
        projectId: 'p-alice',
        createdAt: serverTimestamp(),
      })
    );
  });

  it('another user can still vote on that project', async () => {
    await seedOwned();
    await assertSucceeds(
      setDoc(doc(as(BOB), 'votes', `${BOB}_p-alice`), {
        userId: BOB,
        projectId: 'p-alice',
        createdAt: serverTimestamp(),
      })
    );
  });

  it('the paired like increment is rejected in the same batch for the author', async () => {
    await seedOwned();
    const db = as(ALICE);
    const batch = writeBatch(db);
    batch.set(doc(db, 'votes', `${ALICE}_p-alice`), {
      userId: ALICE,
      projectId: 'p-alice',
      createdAt: serverTimestamp(),
    });
    batch.update(doc(db, 'projects', 'p-alice'), { likes: 1 });
    await assertFails(batch.commit());
  });

  it('an author cannot upvote their own writing', async () => {
    await seedOwned();
    await assertFails(
      setDoc(doc(as(ALICE), 'litVotes', `${ALICE}_w-alice`), {
        userId: ALICE,
        writingId: 'w-alice',
        createdAt: serverTimestamp(),
      })
    );
  });

  it('another user can vote on that writing', async () => {
    await seedOwned();
    await assertSucceeds(
      setDoc(doc(as(BOB), 'litVotes', `${BOB}_w-alice`), {
        userId: BOB,
        writingId: 'w-alice',
        createdAt: serverTimestamp(),
      })
    );
  });
});

describe('AI insights (projectInsights)', () => {
  const insight = {
    review: 'A clear pipeline.',
    impact: 'Students wait less.',
    suggestion: 'Cache the timetable.',
    model: 'llama-3.3-70b-versatile',
    provider: 'groq',
    contentHash: 'abc123',
    generatedAt: '2026-12-12T09:00:00.000Z',
  };

  const seedInsight = async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'projectInsights', 'p1'), insight);
    });
  };

  it('anyone can read a saved insight, signed in or not', async () => {
    await seedInsight();
    await assertSucceeds(getDoc(doc(anon(), 'projectInsights', 'p1')));
    await assertSucceeds(getDoc(doc(as(BOB), 'projectInsights', 'p1')));
  });

  it('students cannot create, change or delete one', async () => {
    await seedInsight();
    await assertFails(setDoc(doc(as(ALICE), 'projectInsights', 'p2'), insight));
    await assertFails(updateDoc(doc(as(ALICE), 'projectInsights', 'p1'), { review: 'Changed.' }));
    await assertFails(deleteDoc(doc(as(ALICE), 'projectInsights', 'p1')));
  });

  it('not even an admin can: only the server (Admin SDK) writes them', async () => {
    await seedInsight();
    await assertFails(setDoc(doc(as(ADMIN), 'projectInsights', 'p2'), insight));
    await assertFails(updateDoc(doc(as(ADMIN), 'projectInsights', 'p1'), { review: 'Changed.' }));
    await assertFails(deleteDoc(doc(as(ADMIN), 'projectInsights', 'p1')));
  });
});

describe('project summary', () => {
  const newProject = (extra: Record<string, unknown> = {}) => ({
    authorUid: ALICE,
    title: 'Shuttle Tracker',
    approvalStatus: 'pending',
    likes: 0,
    comments: [],
    updates: [],
    ...extra,
  });

  it('an author can submit a project with a summary', async () => {
    await assertSucceeds(
      setDoc(doc(as(ALICE), 'projects', 'with-summary'), newProject({ summary: 'Tracks campus shuttles in real time.' }))
    );
  });

  it('a summary has to be text of a reasonable length', async () => {
    await assertFails(setDoc(doc(as(ALICE), 'projects', 'too-long'), newProject({ summary: 'x'.repeat(2001) })));
    await assertFails(setDoc(doc(as(ALICE), 'projects', 'not-text'), newProject({ summary: 42 })));
  });

  it('an author can rewrite or clear the summary later; nobody else can', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'projects', 'summary-edit'), newProject({ approvalStatus: 'approved' }));
    });
    const db = as(ALICE);
    await assertSucceeds(updateDoc(doc(db, 'projects', 'summary-edit'), { summary: 'Rewritten.' }));
    await assertSucceeds(updateDoc(doc(db, 'projects', 'summary-edit'), { summary: '' }));
    await assertFails(updateDoc(doc(db, 'projects', 'summary-edit'), { summary: 'x'.repeat(2001) }));
    await assertFails(updateDoc(doc(as(BOB), 'projects', 'summary-edit'), { summary: 'Not mine.' }));
  });
});
