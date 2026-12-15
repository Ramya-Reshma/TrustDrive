import { expect, it } from 'vitest';
import { dayTyped } from './typed-day';

const now = new Date('2026-12-15T20:00:00Z'); // already 16 December in India

it('reads a day written the Indian way', () => {
  expect(dayTyped('5/1/2026', now)).toBe('2026-01-05');
  expect(dayTyped(' 05-01-2026 ', now)).toBe('2026-01-05');
  expect(dayTyped('16/12/2026', now)).toBe('2026-12-16');
});

it('refuses days that do not exist, days to come and unfinished typing', () => {
  for (const text of ['31/02/2026', '12/25/2026', '17/12/2026', '5/1/26', '', '5/1']) expect(dayTyped(text, now)).toBeNull();
});
