import { afterEach, describe, expect, it, vi } from 'vitest';
import { Msg91SmsSender } from '../identity/sms';

const reply = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

afterEach(() => vi.unstubAllGlobals());

describe('MSG91 sender', () => {
  it('sends the code with the template and the number without a plus sign', async () => {
    const f = reply(200, { type: 'success', message: 'ok' });
    vi.stubGlobal('fetch', f);
    await new Msg91SmsSender('KEY', 'TPL').sendOtp('+919876543210', '123456');
    const [url, init] = f.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.searchParams.get('template_id')).toBe('TPL');
    expect(url.searchParams.get('mobile')).toBe('919876543210');
    expect(url.searchParams.get('otp')).toBe('123456');
    expect((init.headers as Record<string, string>).authkey).toBe('KEY');
  });

  it('fails when MSG91 answers 200 but says error, without leaking the number, code or key', async () => {
    vi.stubGlobal('fetch', reply(200, { type: 'error', message: 'Template not approved' }));
    const err = await new Msg91SmsSender('SECRETKEY', 'TPL').sendOtp('+919876543210', '654321').catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('Template not approved');
    for (const secret of ['SECRETKEY', '919876543210', '654321']) expect((err as Error).message).not.toContain(secret);
  });

  it('fails on an HTTP error status', async () => {
    vi.stubGlobal('fetch', reply(401, {}));
    await expect(new Msg91SmsSender('K', 'T').sendOtp('+919876543210', '111111')).rejects.toThrow('MSG91 responded 401');
  });

  it('gives up when MSG91 does not answer in time', async () => {
    vi.stubGlobal('fetch', (_u: unknown, init: RequestInit) => new Promise((_res, rej) => init.signal?.addEventListener('abort', () => rej(init.signal!.reason))));
    await expect(new Msg91SmsSender('K', 'T', 20).sendOtp('+919876543210', '111111')).rejects.toThrow('did not answer in time');
  });
});
