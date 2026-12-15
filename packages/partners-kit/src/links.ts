/** Where a message or a phone alert leads in the phone app. The server writes the website's addresses. */
export type Place =
  | { screen: 'auction' | 'won' | 'invoice'; id: string }
  | { screen: 'home' | 'auctions' | 'money' | 'messages' };

const ID = '([0-9a-f-]{36})';

export function placeOf(link: string | null | undefined): Place | null {
  const path = (link ?? '').replace(/^\/dealer(?=\/|$)/, '') || (link ? '/home' : '');
  const one = (name: string) => path.match(new RegExp(`^/${name}/${ID}$`, 'i'))?.[1];
  const auction = one('auctions');
  if (auction) return { screen: 'auction', id: auction };
  const won = one('won');
  if (won) return { screen: 'won', id: won };
  const invoice = one('invoices');
  if (invoice) return { screen: 'invoice', id: invoice };
  if (path === '/auctions') return { screen: 'auctions' };
  if (path === '/wallet') return { screen: 'money' };
  if (path === '/notifications') return { screen: 'messages' };
  return path ? { screen: 'home' } : null;
}
