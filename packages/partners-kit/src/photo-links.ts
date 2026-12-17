/** A photo's link works for 15 minutes; a new one is taken well before that. */
const KEEP_MS = 10 * 60_000;

/**
 * The server signs photo links anew in every answer. The same photo then has another address each time a list is read, and
 * the phone would download it again every few seconds. This hands out the first address of each photo until it gets old.
 */
export function steadyLinks(clock: () => number = Date.now): (url: string) => string {
  const kept = new Map<string, { url: string; since: number }>();
  return (url) => {
    const photo = url.split('?')[0]!;
    const first = kept.get(photo);
    if (first && clock() - first.since < KEEP_MS) return first.url;
    kept.set(photo, { url, since: clock() });
    return url;
  };
}
