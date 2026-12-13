/** "2h 05m left" / "4m 12s left" / "ended" for countdowns (pass the server-corrected now). */
export function timeLeft(endIso: string, nowMs: number) {
  const s = Math.max(0, Math.floor((Date.parse(endIso) - nowMs) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return s === 0 ? 'ended' : h > 0 ? `${h}h ${String(m).padStart(2, '0')}m left` : `${m}m ${s % 60}s left`;
}
