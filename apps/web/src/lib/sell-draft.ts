import type { SellCarBody } from '@trust-drive/contracts';

/** The seller's answers so far, kept in this browser so they can stop and continue later. Never holds a phone number. */
export interface SellDraft {
  registration?: string;
  make?: { slug?: string; name: string };
  city?: { slug: string; name: string };
  year?: number;
  model?: { id?: string; name: string; fuels: string[] };
  fuel?: SellCarBody['fuel'];
  transmission?: SellCarBody['transmission'];
  /** name null = the seller does not know it. */
  variant?: { id?: string; name: string | null };
  owner?: SellCarBody['owner'];
  km?: { from: number; to: number | null };
  when?: SellCarBody['sell_when'];
}

export const STEPS = 9;
export const FUELS: [SellCarBody['fuel'], string][] = [
  ['petrol', 'Petrol'],
  ['diesel', 'Diesel'],
  ['cng', 'CNG'],
  ['electric', 'Electric'],
  ['hybrid', 'Hybrid'],
];
export const GEARBOXES: [SellCarBody['transmission'], string][] = [
  ['manual', 'Manual'],
  ['automatic', 'Automatic'],
];
export const OWNERS: [SellCarBody['owner'], string][] = [
  ['first', '1st owner'],
  ['second', '2nd owner'],
  ['third', '3rd owner'],
  ['fourth', '4th owner'],
  ['fifth_plus', 'Beyond 4th owner'],
  ['dealer', 'I am a car dealer'],
];
export const WHEN: [SellCarBody['sell_when'], string][] = [
  ['now', 'Immediately'],
  ['month', 'Within a month'],
  ['later', 'After a month'],
  ['price_only', 'Just checking price'],
];
export const KM_RANGES: { from: number; to: number | null }[] = [
  ...Array.from({ length: 10 }, (_, i) => ({ from: i * 10_000, to: (i + 1) * 10_000 })),
  { from: 100_000, to: 125_000 },
  { from: 125_000, to: 150_000 },
  { from: 150_000, to: null },
];

export const labelOf = <T extends string>(list: [T, string][], key: T) => list.find(([k]) => k === key)![1];
const km = (n: number) => n.toLocaleString('en-IN');
export const kmLabel = (r: { from: number; to: number | null }) => (r.to === null ? `More than ${km(r.from)} Km` : `${km(r.from)} Km - ${km(r.to)} Km`);
/** Short form for the answers at the top: 10k - 20k km. */
export const kmShort = (r: { from: number; to: number | null }) => (r.to === null ? `${r.from / 1000}k+ km` : `${r.from / 1000}k - ${r.to / 1000}k km`);

/** Whether each of the first eight questions has an answer (the ninth is the phone number). */
function answers(d: SellDraft): boolean[] {
  return [!!d.make, !!d.city, !!d.year, !!d.model, !!(d.fuel && d.transmission && d.variant), !!d.owner, !!d.km, !!d.when];
}
export const answered = (d: SellDraft) => answers(d).filter(Boolean).length;
/** The first question without an answer, 1 to 9. */
export function nextStep(d: SellDraft): number {
  const i = answers(d).indexOf(false);
  return i < 0 ? STEPS : i + 1;
}

/** The finished answers as the API takes them. Only for a draft whose nextStep is the last one. */
export function toCar(d: SellDraft): SellCarBody {
  return {
    ...(d.make!.slug ? { make_slug: d.make!.slug } : { make_other: d.make!.name }),
    ...(d.model!.id ? { model_id: d.model!.id } : { model_other: d.model!.name }),
    ...(d.variant!.id ? { variant_id: d.variant!.id } : d.variant!.name ? { variant_other: d.variant!.name } : {}),
    mfg_year: d.year!,
    fuel: d.fuel!,
    transmission: d.transmission!,
    owner: d.owner!,
    km_to: d.km!.to,
    sell_when: d.when!,
  };
}

const KEY = 'td_sell_draft_v1';
export function loadDraft(): SellDraft {
  try {
    return (JSON.parse(localStorage.getItem(KEY) ?? '{}') as SellDraft | null) ?? {};
  } catch {
    return {};
  }
}
export function saveDraft(d: SellDraft) {
  try {
    if (Object.keys(d).length) localStorage.setItem(KEY, JSON.stringify(d));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable: the answers last as long as the page */
  }
}
