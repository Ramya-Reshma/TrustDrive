/** "5/1/2026" or "05-01-2026", the way dates are written in India, as "2026-01-05". Null when it is not a day up to today. */
export function dayTyped(text: string, now: Date): string | null {
  const m = text.trim().match(/^(\d{1,2})[/.\-\s](\d{1,2})[/.\-\s](\d{4})$/);
  if (!m) return null;
  const iso = `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  const d = new Date(`${iso}T00:00:00Z`);
  const today = new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10); // India time
  // 31/02 rolls over to March: the same day must come back.
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso && iso <= today ? iso : null;
}
