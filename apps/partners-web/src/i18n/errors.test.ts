import { ApiRequestError } from '@trust-drive/web-kit/api';
import { describe, expect, it } from 'vitest';
import { en } from '@trust-drive/partners-kit/en';
import { describeError } from './errors';
import { ta } from '@trust-drive/partners-kit/ta';

describe('error messages', () => {
  const tooLow = new ApiRequestError(422, 'BID_TOO_LOW', 'The next bid must be at least ₹3,05,000');

  it('keeps the server’s own wording in English, which names the amount', () => {
    expect(describeError(tooLow, 'en', en)).toBe('The next bid must be at least ₹3,05,000');
  });

  it('says it in Tamil by the kind of error', () => {
    expect(describeError(tooLow, 'ta', ta)).toBe(ta.errors.BID_TOO_LOW);
    expect(describeError(new ApiRequestError(0, 'NETWORK', 'No connection.'), 'ta', ta)).toBe(ta.errors.NETWORK);
  });

  it('never shows an unknown failure in the wrong language', () => {
    expect(describeError(new ApiRequestError(500, 'LEDGER_UNBALANCED', 'Journal entry does not balance'), 'ta', ta)).toBe(ta.errors.other);
    expect(describeError(new TypeError('boom'), 'ta', ta)).toBe(ta.errors.other);
    expect(describeError(new TypeError('boom'), 'en', en)).toBe('Something went wrong. Please try again.');
  });
});
