import { decideHandleClaim } from './handleClaim.js';

// POST /api/claim-handle { handle }, served by api/names.ts: claims a public profile
// handle for the signed-in user.
// Runs in a transaction so two people can't take the same handle at once.

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const [{ getAdminDb, verifyAuth, hasServiceAccountCredentials }, { FieldValue }] = await Promise.all([
      import('./admin.js'),
      import('firebase-admin/firestore'),
    ]);

    if (!hasServiceAccountCredentials()) {
      return res.status(503).json({ error: 'Handles are temporarily unavailable.' });
    }

    let uid: string;
    try {
      uid = (await verifyAuth(req)).uid;
    } catch (err: any) {
      return res.status(err?.status || 401).json({ error: err?.message || 'Unauthorized' });
    }

    const db = getAdminDb();
    const rawHandle = req.body?.handle;

    const result = await db.runTransaction(async (tx: any) => {
      const userRef = db.collection('users').doc(uid);
      const normalized = typeof rawHandle === 'string' ? rawHandle.trim().replace(/^@/, '').toLowerCase() : '';
      const handleRef = normalized ? db.collection('handles').doc(normalized) : null;

      const [userSnap, handleSnap] = await Promise.all([
        tx.get(userRef),
        handleRef ? tx.get(handleRef) : Promise.resolve(null),
      ]);
      const user = userSnap.exists ? userSnap.data() : null;

      const decision = decideHandleClaim({
        uid,
        rawHandle,
        currentOwnerUid: handleSnap?.exists ? handleSnap.data()?.uid ?? null : null,
        userExists: !!user,
        userHandle: user?.handle ?? null,
        userHandleLocked: user?.handleLocked === true,
      });
      if ('error' in decision || decision.noop) return decision;

      tx.set(db.collection('handles').doc(decision.handle), {
        uid,
        claimedAt: FieldValue.serverTimestamp(),
      });
      if (decision.releaseHandle) {
        tx.delete(db.collection('handles').doc(decision.releaseHandle));
      }
      tx.update(userRef, { handle: decision.handle, handleLocked: true });
      return decision;
    });

    if ('error' in result) return res.status(result.status).json({ error: result.error });
    return res.status(200).json({ handle: result.handle });
  } catch (err: any) {
    console.error('[claim-handle] failed:', err?.message || err);
    return res.status(500).json({ error: 'Could not save your handle. Please try again.' });
  }
}
