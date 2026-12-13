'use client';

import Link from 'next/link';
import { useLang } from '@/i18n';

export default function NotFound() {
  const { t } = useLang();
  return (
    <div className="mx-auto max-w-sm space-y-3 pt-10 text-center">
      <p className="text-lg font-semibold">{t.errors.NOT_FOUND}</p>
      <Link href="/home" className="inline-flex min-h-12 items-center rounded-xl bg-brand-600 px-5 font-semibold text-white">
        {t.nav.home}
      </Link>
    </div>
  );
}
