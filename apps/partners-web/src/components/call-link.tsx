'use client';

import { useLang } from '@/i18n';
import { HELP_PHONE } from '@trust-drive/partners-kit/help';
import { PhoneIcon } from './icons';

/** A quiet "Call us" text link with the number, never a big button. */
export function CallLink({ label }: { label?: string }) {
  const { t } = useLang();
  return (
    <a href={`tel:${HELP_PHONE.tel}`} className="inline-flex min-h-11 items-center gap-2 rounded-lg text-[0.9375rem] font-semibold text-brand-700 hover:underline">
      <PhoneIcon className="h-5 w-5 shrink-0" />
      <span>
        {label ?? t.common.call} <span className="whitespace-nowrap font-normal text-muted">{HELP_PHONE.display}</span>
      </span>
    </a>
  );
}
