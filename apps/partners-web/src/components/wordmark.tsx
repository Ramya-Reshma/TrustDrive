import Link from 'next/link';

/** The logo is the same in every language, so its words are not in the dictionaries. */
const LOGO = { trust: 'TRUST', drive: 'DRIVE', partners: 'Partners' };

export function Wordmark({ large = false }: { large?: boolean }) {
  return (
    <Link href="/" className="flex min-h-11 flex-col justify-center leading-none">
      <span className={`block font-extrabold tracking-wide ${large ? 'text-lg' : 'text-sm'}`}>
        {LOGO.trust} <span className="text-brand-200">{LOGO.drive}</span>
      </span>
      <span className={`block font-bold tracking-tight ${large ? 'text-3xl' : 'text-2xl'}`}>{LOGO.partners}</span>
    </Link>
  );
}
