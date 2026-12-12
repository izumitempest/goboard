import { Project, Badge } from '../types';

// Anonymous comments were removed. These are the words their generated names used
// ("SwiftFox_42"), kept so the ones already posted stay anonymous.
const ADJECTIVES = ['Silent', 'Binary', 'Crypto', 'Pixel', 'Quantum', 'Rapid', 'Cyber', 'Null', 'Mega', 'Giga', 'Nano', 'Happy', 'Angry', 'Swift'];
const NOUNS = ['Coder', 'Byte', 'Glitch', 'Surfer', 'Ninja', 'Wizard', 'Script', 'Bot', 'Compiler', 'Server', 'Node', 'Badger', 'Fox', 'Hawk'];

export const generateSlug = (title: string): string => {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-') // Replace non-alphanumeric characters with hyphens
    .replace(/^-+|-+$/g, '');    // Remove leading/trailing hyphens
};

const ANONYMOUS_NAME = new RegExp(`^(${ADJECTIVES.join('|')})(${NOUNS.join('|')})_\\d{1,3}$`);

/** True for the generated names of comments posted anonymously, e.g. "SwiftFox_42". */
export const isAnonymousName = (name?: string | null): boolean => ANONYMOUS_NAME.test(String(name || ''));

export const formatDate = (dateString: string): string => {
  const options: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' };
  return new Date(dateString).toLocaleDateString('en-US', options);
};

export const formatTimeAgo = (dateString?: string | null): string => {
  if (!dateString) return '';
  const past = new Date(dateString).getTime();
  if (isNaN(past)) return '';
  const now = Date.now();
  const diffSec = Math.floor((now - past) / 1000);

  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h ago`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay === 1) return 'yesterday';
  if (diffDay < 30) return `${diffDay}d ago`;
  const diffMonth = Math.floor(diffDay / 30);
  if (diffMonth < 12) return `${diffMonth}mo ago`;
  return `${Math.floor(diffMonth / 12)}y ago`;
};

export const getProjectBadges = (project: Project): Badge[] => {
  const badges: Badge[] = [];

  // Gold / Campus Choice Logic
  if (project.likes >= 100) {
    badges.push({ label: 'Campus Choice', color: 'bg-yellow-100 text-yellow-800 border-yellow-200', icon: '👑' });
  } else if (project.likes >= 50) {
    badges.push({ label: 'Rising Star', color: 'bg-blue-50 text-blue-700 border-blue-200', icon: '🚀' });
  }

  // Engagement Logic
  if (project.comments.length >= 5) {
    badges.push({ label: 'Hot Topic', color: 'bg-orange-50 text-orange-700 border-orange-200', icon: '🔥' });
  }

  // Category specific
  if (project.category === 'Artificial Intelligence') {
    badges.push({ label: 'Future Tech', color: 'bg-purple-50 text-purple-700 border-purple-200', icon: '🔮' });
  }

  return badges;
};

export interface RankDefinition {
  rank: string;
  min: number;
  max: number | null;
  emoji: string;
}

export const RANKS: RankDefinition[] = [
  { rank: 'Freshman Coder', min: 0, max: 99, emoji: '🎓' },
  { rank: 'Rising Dev', min: 100, max: 299, emoji: '🚀' },
  { rank: 'Code Ninja', min: 300, max: 599, emoji: '🥷' },
  { rank: 'Campus Builder', min: 600, max: 999, emoji: '🏗️' },
  { rank: 'Campus Legend', min: 1000, max: 1999, emoji: '🌟' },
  { rank: 'Hall of Fame', min: 2000, max: null, emoji: '🏆' },
];

const RANK_THRESHOLDS = [...RANKS].reverse();

export const RANK_EMOJIS: Record<string, string> = Object.fromEntries(
  RANKS.map((r) => [r.rank, r.emoji])
);

export const getRank = (xp: number): string => {
  return RANK_THRESHOLDS.find(t => xp >= t.min)?.rank || 'Freshman Coder';
};

export const cleanOldFirebaseUrl = (url: string | null | undefined): string | null => {
  if (!url) return null;
  if (
    url.includes('firebasestorage.app') || 
    url.includes('appspot.com') ||
    url.includes('firebasestorage.googleapis.com') ||
    url.startsWith('users/') || 
    url.startsWith('projects/')
  ) {
    return null;
  }
  return url;
};

export const canViewItem = (
  item: { approvalStatus?: string; isSuspended?: boolean; authorUid?: string },
  userId?: string,
  isAdmin?: boolean
): boolean => {
  if (isAdmin) return true;
  if (item.isSuspended) {
    return Boolean(userId && item.authorUid === userId);
  }
  if (item.approvalStatus === 'approved') return true;
  return Boolean(userId && item.authorUid === userId);
};

