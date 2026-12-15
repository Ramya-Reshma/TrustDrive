import { describe, expect, it } from 'vitest';
import { en } from './en';
import { named, countdown, duration, placeName } from './format';
import { ta } from './ta';

const H = 3_600_000;

describe('plain-word times', () => {
  it('writes days, hours and minutes, or minutes and seconds', () => {
    expect(duration(3 * 24 * H, en)).toBe('3 days');
    expect(duration(2 * H + 5 * 60_000, en)).toBe('2 hr 5 min');
    expect(duration(4 * 60_000 + 12_000, en)).toBe('4 min 12 sec');
    expect(duration(9_000, en)).toBe('9 sec');
    expect(duration(2 * H + 5 * 60_000, ta)).toBe('2 மணி 5 நிமிடம்');
  });

  it('counts down to an end time and flags the last two minutes', () => {
    const now = Date.parse('2026-01-01T10:00:00Z');
    expect(countdown('2026-01-01T10:10:00Z', now, en)).toEqual({ text: '10 min 0 sec', urgent: false, over: false });
    expect(countdown('2026-01-01T10:02:00Z', now, en)).toEqual({ text: '2 min 0 sec', urgent: true, over: false });
    expect(countdown('2026-01-01T09:59:00Z', now, ta)).toEqual({ text: 'முடிந்தது', urgent: false, over: true });
  });

  it('writes known city names in the reader’s language and leaves others alone', () => {
    expect(placeName('Bengaluru', ta)).toBe('பெங்களூரு');
    expect(placeName('Delhi NCR', ta)).toBe('டெல்லி NCR');
    expect(placeName('Hosur', ta)).toBe('Hosur');
    expect(placeName(null, ta)).toBeNull();
  });
});

describe('codes from the server', () => {
  it('are named whatever their capitals, and stay readable when unknown', () => {
    expect(named({ petrol: 'Petrol' }, 'PETROL')).toBe('Petrol');
    expect(named({}, 'left_door')).toBe('left door');
  });
});
