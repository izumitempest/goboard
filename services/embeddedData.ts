import type { Project } from '../types';
import { projectFromData } from './firestoreService';

// Server-rendered pages (api/render.ts) carry the page's public data in
// <script type="application/json" id="goboard-data">, so the app can show it at once
// instead of waiting for Firestore. It may be a few minutes old (the HTML is cached),
// so pages still load a fresh copy and swap it in.

const APP_DATA_ID = 'goboard-data';

let parsed: { kind?: string; id?: string; data?: any } | null | undefined;

function appData() {
  if (parsed !== undefined) return parsed;
  parsed = null;
  try {
    const text = typeof document !== 'undefined' ? document.getElementById(APP_DATA_ID)?.textContent : null;
    if (text) parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  return parsed;
}

/** The project sent with the page, if the page was for this slug or id. */
export function readEmbeddedProject(slugOrId: string): Project | null {
  const data = appData();
  if (!data || data.kind !== 'project' || !data.id || !data.data) return null;
  if (data.id !== slugOrId && data.data.slug !== slugOrId) return null;
  try {
    return projectFromData(data.id, data.data);
  } catch {
    return null;
  }
}

/** True when this address is the project page whose project came with the page. */
export function hasEmbeddedProjectFor(pathname: string): boolean {
  const match = pathname.match(/^\/project\/([^/?#]+)/);
  if (!match) return false;
  try {
    return readEmbeddedProject(decodeURIComponent(match[1])) !== null;
  } catch {
    return false;
  }
}
