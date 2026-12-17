import { expect, it } from 'vitest';
import { steadyLinks } from './photo-links';

const MINUTE = 60_000;

it('keeps the first address of a photo, so the phone does not load the same photo again', () => {
  let now = 0;
  const link = steadyLinks(() => now);
  expect(link('https://files.example/car-1.jpg?sig=a')).toBe('https://files.example/car-1.jpg?sig=a');
  now = 9 * MINUTE;
  expect(link('https://files.example/car-1.jpg?sig=b')).toBe('https://files.example/car-1.jpg?sig=a');
});

it('takes the new address before the old one stops working (15 minutes)', () => {
  let now = 0;
  const link = steadyLinks(() => now);
  link('https://files.example/car-1.jpg?sig=a');
  now = 10 * MINUTE;
  expect(link('https://files.example/car-1.jpg?sig=b')).toBe('https://files.example/car-1.jpg?sig=b');
  now = 19 * MINUTE;
  expect(link('https://files.example/car-1.jpg?sig=c')).toBe('https://files.example/car-1.jpg?sig=b');
});

it('does not mix up photos', () => {
  const link = steadyLinks(() => 0);
  link('https://files.example/car-1.jpg?sig=a');
  expect(link('https://files.example/car-2.jpg?sig=b')).toBe('https://files.example/car-2.jpg?sig=b');
});
