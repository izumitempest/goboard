// Posts GoBoard news to a Discord channel through an incoming webhook.
//
// Set DISCORD_WEBHOOK_URL in Vercel (Server Settings → Integrations → Webhooks in
// Discord gives you one). Without it every call is a no-op. Optionally set
// DISCORD_ANNOUNCEMENTS_WEBHOOK_URL to send campaign news to a separate channel.
//
// DISCORD_PROJECT_SUBMISSIONS is the webhook of a *forum* channel. When it's set, each
// project gets its own forum post (thread): the approval opens it, and the project's
// updates and stage changes are posted into it, so people can follow a project there.
// Thread ids live in Firestore `discordThreads/{projectId}` (server-only).
//
// Posting never throws and never takes longer than a few seconds, so it can't break
// the XP event, quest check or admin action that triggered it.

export const SITE_URL = (process.env.PUBLIC_SITE_URL || 'https://goboard-psi.vercel.app').replace(/\/+$/, '');

export type DiscordEvent =
  | { kind: 'project_approved'; title: string; slug?: string | null; projectId: string; author: string; authorHandle?: string | null; description?: string }
  | { kind: 'quest_completed'; questTitle: string; xp: number; student: string; handle?: string | null }
  | { kind: 'badges_earned'; badges: string[]; student: string; handle?: string | null }
  | { kind: 'campaign'; phase: 'open' | 'judging' | 'closed'; title: string; tagline?: string; closesAt?: string | null }
  | { kind: 'project_update'; title: string; slug?: string | null; projectId: string; milestone?: string | null; content: string; imageUrl?: string | null }
  | { kind: 'project_status'; title: string; slug?: string | null; projectId: string; statusLabel: string }
  | {
      kind: 'commit_digest';
      title: string;
      slug?: string | null;
      projectId: string;
      repoUrl: string;
      window: string;
      commits: { shortSha: string; message: string; author: string; url: string }[];
    }
  | {
      kind: 'project_comment';
      title: string;
      slug?: string | null;
      projectId: string;
      /** As shown on GoBoard (an older anonymous comment keeps its generated name). */
      author: string;
      content: string;
      /** What it's on: a reply, an update, a commit, or the project itself. */
      context?: string | null;
    };

const COLORS = { project: 0x10b981, quest: 0x3b82f6, badge: 0xf59e0b, campaign: 0x8b5cf6, update: 0x0ea5e9, comment: 0x64748b };

const projectUrl = (projectId: string, slug?: string | null) =>
  `${SITE_URL}/project/${encodeURIComponent(slug || projectId)}`;

/** Stops names and titles from being read as Discord formatting or mentions. */
export function escapeDiscord(text: string, max = 200): string {
  const clean = String(text || '')
    .replace(/[\\*_~`|>#\[\]()]/g, (c) => `\\${c}`)
    .replace(/@/g, '@​')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

const profileUrl = (handle?: string | null) => (handle ? `${SITE_URL}/u/${encodeURIComponent(handle)}` : null);
const who = (name: string, handle?: string | null) => {
  const n = escapeDiscord(name, 80);
  const url = profileUrl(handle);
  return url ? `[${n}](${url})` : n;
};

/** Builds the webhook payload. Pure, so it can be tested without a network. */
export function buildDiscordMessage(event: DiscordEvent): Record<string, unknown> {
  let embed: Record<string, unknown>;
  switch (event.kind) {
    case 'project_approved': {
      const url = projectUrl(event.projectId, event.slug);
      embed = {
        title: `🚀 New project: ${escapeDiscord(event.title, 120)}`,
        url,
        description: [
          `By ${who(event.author, event.authorHandle)}`,
          event.description ? escapeDiscord(event.description, 280) : null,
        ]
          .filter(Boolean)
          .join('\n\n'),
        color: COLORS.project,
      };
      break;
    }
    case 'quest_completed':
      embed = {
        title: `✅ Quest passed: ${escapeDiscord(event.questTitle, 120)}`,
        description: `${who(event.student, event.handle)} earned +${event.xp} XP.`,
        url: profileUrl(event.handle) || SITE_URL,
        color: COLORS.quest,
      };
      break;
    case 'badges_earned':
      embed = {
        title: `🏅 New badge${event.badges.length === 1 ? '' : 's'}: ${event.badges.map((b) => escapeDiscord(b, 40)).join(', ')}`,
        description: `Earned by ${who(event.student, event.handle)}.`,
        url: profileUrl(event.handle) || SITE_URL,
        color: COLORS.badge,
      };
      break;
    case 'campaign': {
      const heading =
        event.phase === 'open'
          ? `📣 Campaign open: ${escapeDiscord(event.title, 120)}`
          : event.phase === 'judging'
          ? `⚖️ Entries closed, judging started: ${escapeDiscord(event.title, 120)}`
          : `🏆 Campaign ended: ${escapeDiscord(event.title, 120)}. See the winners!`;
      const lines = [event.tagline ? escapeDiscord(event.tagline, 280) : null];
      if (event.phase === 'open' && event.closesAt) {
        const t = Math.floor(new Date(event.closesAt).getTime() / 1000);
        if (Number.isFinite(t)) lines.push(`Entries close <t:${t}:R> (<t:${t}:f>).`);
      }
      embed = { title: heading, description: lines.filter(Boolean).join('\n\n'), url: SITE_URL, color: COLORS.campaign };
      break;
    }
    case 'project_update': {
      embed = {
        title: event.milestone ? `🏁 Milestone: ${escapeDiscord(event.milestone, 120)}` : '📝 New update',
        url: projectUrl(event.projectId, event.slug),
        description: escapeDiscord(event.content, 600),
        color: COLORS.update,
      };
      if (event.imageUrl && /^https:\/\//.test(event.imageUrl)) embed.image = { url: event.imageUrl };
      break;
    }
    case 'commit_digest': {
      const shown = event.commits.slice(-10);
      const lines = shown.map((c) => {
        const sha = c.url ? `[\`${c.shortSha}\`](${c.url})` : `\`${c.shortSha}\``;
        return `${sha} ${escapeDiscord(c.message, 100)} · ${escapeDiscord(c.author, 40)}`;
      });
      if (event.commits.length > shown.length) lines.unshift(`…and ${event.commits.length - shown.length} earlier`);
      embed = {
        title: `🔨 ${event.commits.length} new commit${event.commits.length === 1 ? '' : 's'} ${escapeDiscord(event.window, 40)}`,
        url: `${event.repoUrl.replace(/\/+$/, '')}/commits`,
        description: lines.join('\n'),
        color: COLORS.update,
      };
      break;
    }
    case 'project_comment':
      embed = {
        // No profile link: older anonymous comments must stay anonymous
        title: `💬 ${escapeDiscord(event.author, 80)}${event.context ? ` ${escapeDiscord(event.context, 120)}` : ' commented'}`,
        url: projectUrl(event.projectId, event.slug),
        description: escapeDiscord(event.content, 600),
        color: COLORS.comment,
      };
      break;
    case 'project_status':
      embed = {
        title: `🚦 ${escapeDiscord(event.title, 120)} moved to ${escapeDiscord(event.statusLabel, 40)}`,
        url: projectUrl(event.projectId, event.slug),
        color: COLORS.project,
      };
      break;
  }
  return {
    username: 'GoBoard',
    embeds: [embed],
    // Never ping anyone, whatever a title or name contains.
    allowed_mentions: { parse: [] },
  };
}

/** Only real Discord webhook URLs are used. */
export function isDiscordWebhookUrl(raw: string | undefined): raw is string {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return (
      u.protocol === 'https:' &&
      ['discord.com', 'discordapp.com', 'canary.discord.com', 'ptb.discord.com'].includes(u.hostname) &&
      u.pathname.startsWith('/api/webhooks/')
    );
  } catch {
    return false;
  }
}

export async function postToDiscord(event: DiscordEvent): Promise<void> {
  const url =
    event.kind === 'campaign' && isDiscordWebhookUrl(process.env.DISCORD_ANNOUNCEMENTS_WEBHOOK_URL)
      ? process.env.DISCORD_ANNOUNCEMENTS_WEBHOOK_URL
      : process.env.DISCORD_WEBHOOK_URL;
  if (!isDiscordWebhookUrl(url)) return;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildDiscordMessage(event)),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) console.warn('[discord] webhook answered', res.status);
  } catch (err: any) {
    console.warn('[discord] post failed:', err?.message || err);
  }
}

// ─── Project threads in the forum channel ───

type ProjectThreadEvent = Extract<DiscordEvent, { kind: 'project_approved' | 'project_update' | 'project_status' | 'project_comment' | 'commit_digest' }>;

/** Forum post titles max out at 100 characters. */
export function projectThreadName(title: string): string {
  const clean = String(title || 'Untitled project').replace(/\s+/g, ' ').trim() || 'Untitled project';
  return clean.length > 100 ? `${clean.slice(0, 99)}…` : clean;
}

/** Minimal Firestore surface used here, so tests can pass a fake. */
interface ThreadStore {
  collection(name: string): { doc(id: string): { get(): Promise<{ exists: boolean; data(): any }>; set(data: any, opts?: any): Promise<unknown> } };
}

/** What happened to a forum post; logged, and returned to the client for debugging. */
export type ThreadPostOutcome =
  | 'no-forum-webhook'
  | 'posted-in-thread'
  | 'created-thread'
  | `discord-rejected-${number}`
  | 'failed';

async function discordError(res: { status: number; text?: () => Promise<string> }): Promise<string> {
  const body = res.text ? await res.text().catch(() => '') : '';
  return `${res.status} ${body.slice(0, 300)}`.trim();
}

/**
 * Posts into the project's forum thread, creating the thread on first use (for an
 * approval, or for older projects the first time they post an update). Returns
 * 'no-forum-webhook' when DISCORD_PROJECT_SUBMISSIONS isn't a usable webhook URL, so
 * callers can fall back to the general channel. Never throws; logs every outcome.
 */
export async function postToProjectThread(
  db: ThreadStore,
  event: ProjectThreadEvent,
  intro?: DiscordEvent
): Promise<ThreadPostOutcome> {
  const base = process.env.DISCORD_PROJECT_SUBMISSIONS?.trim();
  const tag = `[discord-thread] ${event.kind} project=${event.projectId}:`;
  if (!isDiscordWebhookUrl(base)) {
    console.warn(tag, base ? 'DISCORD_PROJECT_SUBMISSIONS is not a Discord webhook URL' : 'DISCORD_PROJECT_SUBMISSIONS is not set');
    return 'no-forum-webhook';
  }
  try {
    const ref = db.collection('discordThreads').doc(event.projectId);
    const snap = await ref.get();
    const threadId: string | undefined = snap.exists ? snap.data()?.threadId : undefined;
    const message = buildDiscordMessage(event);

    if (threadId) {
      const res = await fetch(`${base}?wait=true&thread_id=${encodeURIComponent(threadId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(message),
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        console.log(tag, 'posted in thread', threadId);
        return 'posted-in-thread';
      }
      // 404: the thread was deleted in Discord; start a new one below
      if (res.status !== 404) {
        console.warn(tag, 'Discord rejected the thread post:', await discordError(res));
        return `discord-rejected-${res.status}`;
      }
      console.warn(tag, 'thread', threadId, 'no longer exists; starting a new one');
    }

    // New thread: an intro (the project card) first when this isn't the approval itself
    const embeds = [
      ...(intro ? ((buildDiscordMessage(intro).embeds as unknown[]) || []) : []),
      ...((message.embeds as unknown[]) || []),
    ];
    const res = await fetch(`${base}?wait=true`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...message, embeds, thread_name: projectThreadName(event.title) }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      // e.g. 400 "A tag is required" (forum requires tags) or a text channel's webhook
      console.warn(tag, 'Discord rejected the new forum post:', await discordError(res));
      return `discord-rejected-${res.status}`;
    }
    const posted = await res.json().catch(() => null);
    // In a forum, the starter message's channel is the new thread
    if (posted?.channel_id) {
      await ref.set({ threadId: String(posted.channel_id), title: event.title, createdAt: new Date().toISOString() }, { merge: true });
    }
    console.log(tag, 'created thread', posted?.channel_id || '(no id returned)');
    return 'created-thread';
  } catch (err: any) {
    console.warn(tag, 'failed:', err?.message || err);
    return 'failed';
  }
}
