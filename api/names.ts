import claimHandle from './_lib/claimHandleHandler.js';
import projectAvailability from './_lib/projectAvailabilityHandler.js';

// Checks that a name is free: a profile handle or a project title. One function to stay
// within Vercel Hobby's 12. vercel.json rewrites each public address here with ?route=:
//   POST /api/claim-handle         -> route=claim-handle
//   POST /api/project-availability -> route=project-availability

const ROUTES: Record<string, (req: any, res: any) => unknown> = {
  'claim-handle': claimHandle,
  'project-availability': projectAvailability,
};

export default async function handler(req: any, res: any) {
  const route = ROUTES[String(req.query?.route || '')];
  if (!route) return res.status(404).json({ error: 'Not found' });
  return route(req, res);
}
