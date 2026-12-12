import { describe, it, expect } from 'vitest';
import { projectFromStoredFields } from '../../services/projectMapper';

// Every project document (and the copy embedded in the server-rendered page) is
// turned into a Project here. A stored field that isn't mapped never reaches the
// app, which is how the summary went missing once.

const stored = {
  title: 'Shuttle Tracker',
  description: 'Live ETAs for campus shuttles.',
  summary: 'Tracks campus shuttle routes in real time and shows ETAs for each stop.',
  studentName: 'Ada',
  displayName: 'Ada N.',
  level: '300 Level',
  category: 'Mobile App',
  techStack: ['React', 'Node.js'],
  likes: 4,
  status: 'beta',
  approvalStatus: 'approved',
  authorUid: 'u1',
  comments: [{ id: 'c1' }],
  updates: [{ id: 'up1' }],
  // What a Firestore document holds.
  datePosted: { toDate: () => new Date(POSTED_MS) },
};

const POSTED_MS = 1700000000 * 1000;

describe('projectFromStoredFields', () => {
  it('passes the summary through', () => {
    expect(projectFromStoredFields('p1', stored).summary).toBe(
      'Tracks campus shuttle routes in real time and shows ETAs for each stop.'
    );
  });

  it('leaves the summary out when it is blank or missing', () => {
    // The author clearing the summary saves it as ''.
    expect(projectFromStoredFields('p1', { ...stored, summary: '' }).summary).toBeUndefined();
    expect(projectFromStoredFields('p1', { ...stored, summary: '   ' }).summary).toBeUndefined();
    const { summary: _omit, ...withoutSummary } = stored;
    expect(projectFromStoredFields('p1', withoutSummary).summary).toBeUndefined();
  });

  it('maps the rest of the document as before', () => {
    const project = projectFromStoredFields('p1', stored);
    expect(project.id).toBe('p1');
    expect(project.title).toBe('Shuttle Tracker');
    expect(project.displayName).toBe('Ada N.');
    expect(project.techStack).toEqual(['React', 'Node.js']);
    expect(project.likes).toBe(4);
    expect(project.status).toBe('beta');
    expect(project.approvalStatus).toBe('approved');
    expect(project.authorUid).toBe('u1');
    expect(project.datePosted).toBe(new Date(1700000000 * 1000).toISOString());
    expect(project.comments).toHaveLength(1);
    expect(project.updates).toHaveLength(1);
  });

  it('accepts the ISO string the server-rendered page embeds', () => {
    const project = projectFromStoredFields('p1', { ...stored, datePosted: new Date(POSTED_MS).toISOString() });
    expect(project.datePosted).toBe(new Date(POSTED_MS).toISOString());
    expect(project.summary).toBe(stored.summary);
  });

  it('fills defaults for a sparse document', () => {
    const project = projectFromStoredFields('p2', { title: 'T' });
    expect(project.description).toBe('');
    expect(project.techStack).toEqual([]);
    expect(project.likes).toBe(0);
    expect(project.status).toBe('idea');
    expect(project.category).toBe('Web Development');
    expect(project.summary).toBeUndefined();
  });
});
