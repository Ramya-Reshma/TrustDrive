import { randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Aadhaar eSign of the dealer agreement, behind a provider interface (like SMS and payments).
 * The full Aadhaar / Virtual ID goes to the provider only; callers keep the last four digits.
 * A real provider (Signzy, Protean, Digio, ...) plugs in here; ESIGN_PROVIDER picks it.
 */
export interface EsignStart {
  /** Provider transaction id (stored; no Aadhaar in it). */
  txnId: string;
  expiresAt: Date;
  /** Simulated provider only: the OTP to enter. */
  devOtp?: string;
}

export interface EsignProvider {
  readonly name: string;
  /** Sends the Aadhaar OTP for signing a document with this SHA-256. */
  start(input: { aadhaarOrVid: string; signerName: string; documentSha256: string }): Promise<EsignStart>;
  /** Checks the OTP the signer entered. */
  verify(input: { txnId: string; otp: string }): Promise<{ ok: boolean }>;
}

export const SIMULATED_ESIGN_OTP = '123456';

/** Development and tests: every transaction's OTP is 123456. Refused in production (config). */
export class SimulatedEsignProvider implements EsignProvider {
  readonly name = 'simulated';

  async start(): Promise<EsignStart> {
    return { txnId: `SIM-ESIGN-${randomBytes(8).toString('hex').toUpperCase()}`, expiresAt: new Date(Date.now() + 10 * 60_000), devOtp: SIMULATED_ESIGN_OTP };
  }

  async verify(input: { txnId: string; otp: string }): Promise<{ ok: boolean }> {
    const a = Buffer.from(input.otp.padEnd(6, ' '));
    const b = Buffer.from(SIMULATED_ESIGN_OTP);
    return { ok: input.txnId.startsWith('SIM-ESIGN-') && a.length === b.length && timingSafeEqual(a, b) };
  }
}

export const ESIGN_PROVIDER = Symbol('ESIGN_PROVIDER');

export function createEsignProvider(name: 'simulated'): EsignProvider {
  switch (name) {
    case 'simulated':
      return new SimulatedEsignProvider();
  }
}
