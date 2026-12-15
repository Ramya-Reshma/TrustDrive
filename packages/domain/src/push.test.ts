import { describe, expect, it } from 'vitest';
import { PUSH_KINDS, pushLifeSeconds, pushText } from './push';

describe('phone alerts', () => {
  it('says every alert in both languages, with no number that should stay private', () => {
    for (const kind of PUSH_KINDS) {
      const en = pushText(kind, 'en', 'Maruti Swift');
      const ta = pushText(kind, 'ta', 'Maruti Swift');
      expect(ta.title, kind).toMatch(/[஀-௿]/);
      expect(ta.body, kind).toMatch(/[஀-௿]/);
      for (const line of [en.title, en.body, ta.title, ta.body]) {
        expect(line.trim(), kind).not.toBe('');
        expect(line, kind).not.toMatch(/₹|\d{3,}/);
      }
    }
  });
  it('uses English until a language is chosen', () => {
    expect(pushText('outbid', null, 'Swift')).toEqual(pushText('outbid', 'en', 'Swift'));
  });
  it('lets an auction alert lapse when it is no longer true', () => {
    expect(pushLifeSeconds('ending')).toBe(120);
    expect(pushLifeSeconds('pay')).toBe(86_400);
  });
});
