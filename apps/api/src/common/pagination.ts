import { Errors } from './errors';

/** Keyset cursor over (created_at desc, id desc). Opaque base64url JSON. */
export interface Cursor {
  t: string;
  id: string;
}

export function encodeCursor(createdAt: Date, id: string): string {
  return Buffer.from(JSON.stringify({ t: createdAt.toISOString(), id } satisfies Cursor)).toString('base64url');
}

export function decodeCursor(cursor: string | undefined): Cursor | null {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Cursor;
    if (typeof parsed.t !== 'string' || typeof parsed.id !== 'string' || Number.isNaN(Date.parse(parsed.t))) throw new Error();
    return parsed;
  } catch {
    throw Errors.validation('Invalid cursor');
  }
}

/** Fetch limit+1 rows, then call this to build the page. */
export function toPage<T extends { created_at: Date; id: string }, V>(rows: T[], limit: number, map: (r: T) => V) {
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const last = pageRows[pageRows.length - 1];
  return {
    data: pageRows.map(map),
    page: { next_cursor: hasMore && last ? encodeCursor(last.created_at, last.id) : null, has_more: hasMore },
  };
}
