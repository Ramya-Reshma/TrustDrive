import type { Dictionary } from './en';

const INDIA = 'Asia/Kolkata';

/** "14 Dec, 10:00 am" with the weekday, in India time. */
export function dateTime(iso: string, t: Dictionary): string {
  return new Date(iso).toLocaleString(t.locale, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: INDIA });
}

export function day(iso: string, t: Dictionary): string {
  return new Date(iso).toLocaleDateString(t.locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: INDIA });
}

/** A length of time in plain words: days, then hours and minutes, then minutes and seconds. */
export function duration(ms: number, t: Dictionary): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s >= 48 * 3600) return t.time.days(Math.floor(s / 86_400));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${t.time.hours(h)} ${t.time.minutes(m)}`;
  return m > 0 ? `${t.time.minutes(m)} ${t.time.seconds(s % 60)}` : t.time.seconds(s);
}

export function countdown(endIso: string, nowMs: number, t: Dictionary): { text: string; urgent: boolean; over: boolean } {
  const ms = Date.parse(endIso) - nowMs;
  if (ms < 1000) return { text: t.time.ended, urgent: false, over: true };
  return { text: duration(ms, t), urgent: ms <= 120_000, over: false };
}

/** City names come from the API in English. */
export function placeName(name: string | null, t: Dictionary): string | null {
  if (!name) return null;
  return t.cities[name.trim().toLowerCase().replace(/\s+/g, '-')] ?? name;
}

/** Turns a code such as `left_door` into words when the dictionary has no name for it. */
export const named = (map: Record<string, string>, code: string) => map[code] ?? map[code.toLowerCase()] ?? code.replace(/_/g, ' ');
