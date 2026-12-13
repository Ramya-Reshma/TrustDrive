'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { Button, Card, Spinner } from '@trust-drive/web-kit/ui';
import { useSession } from '@trust-drive/web-kit/session';

export default function AccountPage() {
  const router = useRouter();
  const { me, loading, logout } = useSession();
  useEffect(() => {
    if (!loading && !me) router.replace('/login?next=/account');
  }, [loading, me, router]);
  if (loading || !me) return <Spinner />;
  return (
    <div className="mx-auto max-w-md space-y-4">
      <h1 className="text-2xl font-bold">Account</h1>
      <Card className="flex items-center justify-between">
        <div>
          <p className="font-medium">{me.name ?? 'Trust Drive staff'}</p>
          <p className="text-sm text-muted">{me.phone_masked}</p>
        </div>
        <Button
          variant="secondary"
          onClick={async () => {
            await logout();
            router.replace('/login');
          }}
        >
          Sign out
        </Button>
      </Card>
    </div>
  );
}
