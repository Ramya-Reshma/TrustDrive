import type { DealerVehicleInfoView } from '@trust-drive/contracts';
import type { Dictionary } from '../i18n/en';

type Entry = DealerVehicleInfoView['history'][number];

/** One line of a car's history, written in the dealer's language from the number the server sends with it. */
export function historyLine(h: Entry, t: Dictionary): { title: string; detail: string | null } {
  const w = t.auction.history;
  const n = h.value;
  switch (h.kind) {
    case 'inspection':
      if (n !== null) return { title: w.inspected(n.toFixed(1)), detail: null };
      break;
    case 'odometer':
      if (n !== null) return { title: w.km(n.toLocaleString('en-IN')), detail: (h.detail && w.sources[h.detail]) || null };
      break;
    case 'auction':
      return { title: w.notSold, detail: null };
    case 'ownership':
      if (n !== null) return { title: n === 0 ? w.owner : w.ownerChanged(n), detail: null };
      break;
    case 'registration':
      return { title: w.rcChecked, detail: n !== null ? w.ownerNumber(n) : null };
  }
  return { title: h.title, detail: h.detail };
}
