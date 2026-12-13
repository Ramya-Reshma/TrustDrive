import type { Metadata } from 'next';
import { Noto_Sans_Tamil } from 'next/font/google';
import { PartnersLanding } from './landing';

// Tamil type for this page only. Self-hosted by Next.js (no request to Google from the browser) and not preloaded:
// the file downloads only when Tamil text is on screen.
const tamil = Noto_Sans_Tamil({ subsets: ['tamil'], variable: '--font-tamil', display: 'swap', preload: false });

export const metadata: Metadata = {
  title: 'Trust Partners for dealers',
  description: 'For used-car dealers: buy inspected cars from owners in auctions on your phone. Deposit, papers and rules explained simply, in English and Tamil.',
};

/** Public page for dealers thinking of joining (no sign-in). Joining itself happens in the dealer portal at /dealer. */
export default function PartnersPage() {
  return (
    <div className={tamil.variable}>
      <PartnersLanding />
    </div>
  );
}
