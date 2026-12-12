import { Project, GeminiInsight } from "../types";
import { auth } from "./firebase";

/** An AI endpoint failure, with the status the server answered with (0 when it couldn't be reached). */
export class AiRequestError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'AiRequestError';
    this.status = status;
  }
}

/**
 * POSTs to /api/insight and returns the parsed body, or throws an AiRequestError
 * carrying the server's message. Signed-in users send their ID token; signed-out
 * callers go without one, which the server accepts when it already has a saved
 * answer. Nothing here invents a fallback text: when the AI doesn't answer, the
 * caller is told so and can show the server's "try again" message.
 */
async function postToAi(payload: Record<string, unknown>): Promise<any> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const currentUser = auth.currentUser;
  if (currentUser) {
    try {
      headers.Authorization = `Bearer ${await currentUser.getIdToken()}`;
    } catch {
      // No fresh token (e.g. offline): send the request without one.
    }
  }

  let response: Response;
  try {
    response = await fetch('/api/insight', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
  } catch {
    throw new AiRequestError('Could not reach the AI service. Check your connection and try again.', 0);
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new AiRequestError(
      typeof data?.error === 'string' ? data.error : `The AI service did not answer (HTTP ${response.status}).`,
      response.status
    );
  }
  return data;
}

/**
 * The AI insight for a project. Only the project id is sent: the server reads the
 * project itself, reuses a saved insight while the project hasn't changed, and
 * otherwise writes one (which needs a signed-in user).
 */
export const generateProjectInsight = async (project: Pick<Project, 'id'>): Promise<GeminiInsight> => {
  const data = await postToAi({ projectId: project.id });
  if (typeof data?.review !== 'string' || typeof data?.impact !== 'string' || typeof data?.suggestion !== 'string') {
    throw new AiRequestError('The AI returned an incomplete insight. Please try again.', 502);
  }
  return data as GeminiInsight;
};

export interface ProjectSummaryDraft {
  /** Short one/two-sentence blurb for cards and the submission form. */
  description: string;
  /** Longer paragraph shown on the public project page. */
  summary: string;
}

/**
 * Ask the server to draft a project description + summary from the repo behind
 * `repoFullName` (e.g. "gouni/shuttle-tracker"). Requires a signed-in user;
 * throws an AiRequestError with a user-presentable message on failure.
 */
export const generateProjectSummary = async (input: {
  repoFullName: string;
  title?: string;
  techStack?: string;
}): Promise<ProjectSummaryDraft> => {
  const data = await postToAi({
    action: 'describe',
    repoFullName: input.repoFullName,
    title: input.title || '',
    techStack: input.techStack || '',
  });
  if (typeof data?.description !== 'string' || typeof data?.summary !== 'string') {
    throw new AiRequestError('The AI returned an incomplete draft. Please try again.', 502);
  }
  return { description: data.description, summary: data.summary };
};
