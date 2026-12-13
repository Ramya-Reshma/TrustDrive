'use client';

import { Spinner } from '@trust-drive/web-kit/ui';
import { useLang } from '@/i18n';

export const Loading = () => <Spinner label={useLang().t.common.loading} />;
