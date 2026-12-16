import { describe, expect, it } from 'vitest';
import { activeMode, modeForPath, parseMode, tabActive, TABS } from './mode';

describe('buy and sell mode', () => {
  it('only accepts the two known modes', () => {
    expect(parseMode('buy')).toBe('buy');
    expect(parseMode('sell')).toBe('sell');
    expect(parseMode('dealer')).toBeNull();
    expect(parseMode(null)).toBeNull();
  });

  it('a page that belongs to one mode decides the tabs, even against the saved choice', () => {
    expect(activeMode('/sell/listing', 'buy')).toBe('sell');
    expect(activeMode('/my-submissions/abc', 'buy')).toBe('sell');
    expect(activeMode('/cars/swift-2019', 'sell')).toBe('buy');
    expect(activeMode('/reservations/1', 'sell')).toBe('buy');
  });

  it('shared pages use the saved choice, and with none the app must ask', () => {
    for (const p of ['/', '/account', '/notifications', '/invoices/9']) {
      expect(modeForPath(p)).toBeNull();
      expect(activeMode(p, 'sell')).toBe('sell');
      expect(activeMode(p, null)).toBeNull();
    }
  });

  it('does not mistake a longer word for a mode area', () => {
    expect(modeForPath('/selling-tips')).toBeNull();
    expect(modeForPath('/buyers')).toBeNull();
  });

  it('marks the open tab; Home matches only the front page', () => {
    expect(tabActive('/', '/')).toBe(true);
    expect(tabActive('/', '/buy')).toBe(false);
    expect(tabActive('/buy', '/buy')).toBe(true);
    expect(tabActive('/sell', '/sell/listing')).toBe(true);
  });

  it('every tab belongs to its mode or is shared', () => {
    for (const mode of ['buy', 'sell'] as const) {
      for (const t of TABS[mode]) expect([mode, null]).toContain(modeForPath(t.href));
    }
  });
});
