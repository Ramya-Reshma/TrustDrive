import { createHash } from 'node:crypto';
import type { AppConfig } from '../config/env';

export interface ChallanRecord {
  provider: string;
  /** 'unavailable' when the provider could not answer: the dealer is told, never shown a made-up "clear". */
  status: 'clear' | 'pending' | 'unavailable';
  count: number;
  totalPaise: number;
}

/** Traffic-challan check port (same adapter pattern as the registration lookup). Production wiring comes with the provider contract. */
export interface ChallanProvider {
  readonly name: string;
  lookup(registration: string): Promise<ChallanRecord>;
}
export const CHALLAN_PROVIDER = Symbol('CHALLAN_PROVIDER');

export class DisabledChallanProvider implements ChallanProvider {
  readonly name = 'none';
  async lookup(): Promise<ChallanRecord> {
    return { provider: this.name, status: 'unavailable', count: 0, totalPaise: 0 };
  }
}

/** Deterministic fake for development and tests. Numbers in the "ZZ" series: …0010 → two pending challans; everything else clear unless the hash says one. */
export class SimulatedChallanProvider implements ChallanProvider {
  readonly name = 'simulated';
  async lookup(registration: string): Promise<ChallanRecord> {
    if (/^[A-Z]{2}\d{1,2}ZZ\d*0010$/.test(registration)) return { provider: this.name, status: 'pending', count: 2, totalPaise: 1_500_00 };
    const h = createHash('sha256').update(`challan:${registration}`).digest();
    return h[0]! % 8 === 0 ? { provider: this.name, status: 'pending', count: 1, totalPaise: 500_00 } : { provider: this.name, status: 'clear', count: 0, totalPaise: 0 };
  }
}

export function createChallanProvider(cfg: AppConfig): ChallanProvider {
  return cfg.REGISTRATION_LOOKUP_PROVIDER === 'none' ? new DisabledChallanProvider() : new SimulatedChallanProvider();
}
