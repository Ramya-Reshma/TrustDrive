import type { DealerVehicleInfoView } from '@trust-drive/contracts';
import { describe, expect, it } from 'vitest';
import { en } from '../i18n/en';
import { ta } from '../i18n/ta';
import { historyLine } from './history';

type Entry = DealerVehicleInfoView['history'][number];
const line = (kind: Entry['kind'], value: number | null, detail: string | null = null): Entry => ({
  at: '2026-12-13T09:00:00.000Z',
  kind,
  title: `server ${kind}`,
  detail,
  value,
});

describe('car history in the dealer’s language', () => {
  it('writes each kind of line from its number', () => {
    expect(historyLine(line('inspection', 8.4), en).title).toBe('Inspected, score 8.4/10');
    expect(historyLine(line('odometer', 38200, 'inspection'), en)).toEqual({ title: 'Meter showed 38,200 km', detail: 'At the inspection' });
    expect(historyLine(line('auction', 1), en).title).toBe('Earlier auction, not sold');
    expect(historyLine(line('ownership', 0), en).title).toBe('Owner on our record');
    expect(historyLine(line('ownership', 2), en).title).toBe('Owner changed (change 2)');
    expect(historyLine(line('registration', 2), en)).toEqual({ title: 'RC checked', detail: 'Owner number 2' });
  });

  it('leaves no English on a Tamil screen', () => {
    const lines = [
      historyLine(line('inspection', 8.4, 'Report version 2'), ta),
      historyLine(line('odometer', 38200, 'seller'), ta),
      historyLine(line('odometer', 38200, 'document'), ta),
      historyLine(line('odometer', 38200, 'service'), ta),
      historyLine(line('auction', 1), ta),
      historyLine(line('ownership', 0), ta),
      historyLine(line('ownership', 1), ta),
      historyLine(line('registration', null), ta),
    ];
    for (const l of lines) expect(`${l.title} ${l.detail ?? ''}`.replace(/RC|server/g, '')).not.toMatch(/[A-Za-z]{2,}/);
  });

  it('shows the server’s words for a kind it does not know', () => {
    expect(historyLine({ ...line('inspection', null), kind: 'flood' as Entry['kind'], title: 'Flood damage', detail: 'note' }, ta)).toEqual({ title: 'Flood damage', detail: 'note' });
  });
});
