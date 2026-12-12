import { describe, expect, it } from 'vitest';
import { hasRewardableOnboarding } from '../../shared/xpRules';

describe('hasRewardableOnboarding', () => {
  it('pays once department and a valid level are filled in', () => {
    expect(hasRewardableOnboarding({ department: 'Computer Science', academicLevel: '400 Level' })).toBe(true);
    expect(hasRewardableOnboarding({ department: 'CS', academicLevel: '200L' })).toBe(true);
  });

  it('does not pay for a skipped onboarding with nothing filled in', () => {
    expect(hasRewardableOnboarding({})).toBe(false);
    expect(hasRewardableOnboarding({ department: '', academicLevel: '' })).toBe(false);
  });

  it('needs both fields, and a recognisable level', () => {
    expect(hasRewardableOnboarding({ department: 'Computer Science' })).toBe(false);
    expect(hasRewardableOnboarding({ academicLevel: '300 Level' })).toBe(false);
    expect(hasRewardableOnboarding({ department: 'Computer Science', academicLevel: 'graduate' })).toBe(false);
    expect(hasRewardableOnboarding({ department: ' x ', academicLevel: '100 Level' })).toBe(false);
  });
});
