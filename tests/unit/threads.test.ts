import { describe, it, expect } from 'vitest';
import { buildThreads, threadRoot, targetOf, targetKey, countComments } from '../../utils/threads';
import { isAnonymousName } from '../../services/utils';
import type { Comment } from '../../types';

const at = (min: number) => new Date(Date.UTC(2026, 11, 11, 10, min)).toISOString();
const c = (id: string, min: number, extra: Partial<Comment> = {}): Comment => ({ id, author: id, content: id, date: at(min), ...extra });

describe('buildThreads', () => {
  it('puts every reply, however deep, flat under the first comment, oldest first', () => {
    const comments = [
      c('root', 0),
      c('r2', 5, { parentCommentId: 'r1' }), // a reply to a reply
      c('r1', 2, { parentCommentId: 'root' }),
      c('other', 1),
    ];
    const general = buildThreads(comments).get('general')!;
    expect(general.map((t) => t.root.id)).toEqual(['root', 'other']);
    expect(general[0].replies.map((r) => r.id)).toEqual(['r1', 'r2']);
    expect(countComments(general)).toBe(4);
  });

  it('groups threads by where the first comment was posted', () => {
    const commit = { sha: 'abc123456', shortSha: 'abc1234', message: 'fix' };
    const grouped = buildThreads([
      c('g', 0),
      c('u', 1, { parentUpdateId: 'up1' }),
      c('k', 2, { parentCommit: commit }),
      // An old reply that didn't copy its thread's commit still joins that thread
      c('k-reply', 3, { parentCommentId: 'k' }),
    ]);
    expect([...grouped.keys()].sort()).toEqual(['commit:abc123456', 'general', 'update:up1']);
    expect(grouped.get('commit:abc123456')![0].replies.map((r) => r.id)).toEqual(['k-reply']);
  });

  it('starts a new thread for a reply whose comment is gone, and survives loops', () => {
    const byId = new Map<string, Comment>();
    const orphan = c('orphan', 0, { parentCommentId: 'deleted' });
    expect(threadRoot(orphan, byId)).toBe(orphan);

    const a = c('a', 0, { parentCommentId: 'b' });
    const b = c('b', 1, { parentCommentId: 'a' });
    const loop = buildThreads([a, b]).get('general')!;
    expect(countComments(loop)).toBe(2);
  });
});

describe('targets', () => {
  it('names each kind of place', () => {
    expect(targetKey(targetOf(c('x', 0)))).toBe('general');
    expect(targetKey(targetOf(c('x', 0, { parentUpdateId: 'u1' })))).toBe('update:u1');
    expect(targetKey(targetOf(c('x', 0, { parentCommit: { sha: 's', shortSha: 's', message: '' } })))).toBe('commit:s');
  });
});

describe('isAnonymousName', () => {
  it('recognises generated names only', () => {
    expect(isAnonymousName('SwiftFalcon_42')).toBe(false); // Falcon isn't one of the nouns
    expect(isAnonymousName('SwiftFox_42')).toBe(true);
    expect(isAnonymousName('QuantumCompiler_7')).toBe(true);
    expect(isAnonymousName('Ada Lovelace')).toBe(false);
    expect(isAnonymousName('SwiftFox')).toBe(false);
    expect(isAnonymousName(undefined)).toBe(false);
  });
});
