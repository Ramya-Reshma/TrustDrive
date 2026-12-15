import type { TopUpOrderView } from '@trust-drive/contracts';

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void };
  }
}

/** What the gateway hands back. The server checks the signature before it records any money. */
export interface CheckoutResult {
  razorpay_payment_id: string;
  razorpay_signature: string;
}

function loadRazorpay(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.onload = () => resolve();
    s.onerror = () => {
      s.remove(); // so that another try loads it again
      reject(new Error('Could not load the payment window'));
    };
    document.body.appendChild(s);
  });
}

/** Opens the Razorpay window for an order. Answers null when the person closes it without paying. */
export async function openCheckout(order: TopUpOrderView, options: { description: string; phone?: string | null }): Promise<CheckoutResult | null> {
  await loadRazorpay();
  return new Promise((resolve) => {
    new window.Razorpay!({
      key: order.key_id,
      order_id: order.provider_order_id,
      amount: order.amount_paise,
      currency: 'INR',
      name: 'Trust Drive',
      description: options.description,
      ...(options.phone ? { prefill: { contact: options.phone } } : {}),
      theme: { color: '#17832c' },
      handler: (r: CheckoutResult) => resolve({ razorpay_payment_id: r.razorpay_payment_id, razorpay_signature: r.razorpay_signature }),
      modal: { ondismiss: () => resolve(null) },
    }).open();
  });
}
