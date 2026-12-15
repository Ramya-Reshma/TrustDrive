import { describe, expect, it } from 'vitest';
import { cleanGstin, gstinOk } from './apply';

describe('GSTIN', () => {
  it('is tidied and checked the way the server does', () => {
    expect(cleanGstin(' 29abcde 1234f1z5 ')).toBe('29ABCDE1234F1Z5');
    expect(gstinOk('29ABCDE1234F1Z5')).toBe(true);
    expect(gstinOk('29ABCDE1234F1Z')).toBe(false);
  });
});
