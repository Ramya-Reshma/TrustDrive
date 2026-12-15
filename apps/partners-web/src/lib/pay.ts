import type { TopUpOrderView } from '@trust-drive/contracts';
import { api } from '@trust-drive/web-kit/api';
import { openCheckout } from '@trust-drive/web-kit/checkout';

/**
 * Pays an order: the real payment window, or straight away on the simulated gateway (development).
 * `path` is the order's address; it has /confirm and /simulate below it. False: the dealer closed the window.
 */
async function pay(order: TopUpOrderView, path: string, description: string, phone?: string | null): Promise<boolean> {
  if (order.provider === 'simulated') {
    await api(`${path}/simulate`, { method: 'POST' });
    return true;
  }
  const paid = await openCheckout(order, { description, phone });
  if (!paid) return false;
  await api(`${path}/confirm`, { method: 'POST', json: paid });
  return true;
}

export async function payDeposit(amountPaise: number, description: string, phone?: string | null): Promise<boolean> {
  const order = (await api<{ data: TopUpOrderView }>('/dealer/wallet/top-up', { method: 'POST', json: { amount_paise: amountPaise }, idempotencyKey: crypto.randomUUID() })).data;
  return pay(order, `/dealer/wallet/top-up/${order.topup_id}`, description, phone);
}

export async function payForCar(resultId: string, description: string, phone?: string | null): Promise<boolean> {
  const order = (await api<{ data: TopUpOrderView }>(`/dealer/results/${resultId}/pay`, { method: 'POST' })).data;
  return pay(order, `/dealer/results/${resultId}/pay`, description, phone);
}
