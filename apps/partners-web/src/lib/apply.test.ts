import { describe, expect, it } from 'vitest';
import { en } from '../i18n/en';
import { cleanGstin, gstinOk, papersMissing, shopMissing } from './apply';

describe('the application form', () => {
  const full = { legal_name: 'Sri Motors', trade_name: '', gstin: '29ABCDE1234F1Z5', address: '12 Anna Salai, Chennai', city: 'chennai' };

  it('tidies and checks the GSTIN the way the server does', () => {
    expect(cleanGstin(' 29abcde 1234f1z5 ')).toBe('29ABCDE1234F1Z5');
    expect(gstinOk('29ABCDE1234F1Z5')).toBe(true);
    expect(gstinOk('29ABCDE1234F1Z')).toBe(false);
  });

  it('names what is missing about the shop', () => {
    expect(shopMissing(full, en)).toEqual([]);
    expect(shopMissing({ ...full, legal_name: ' ', gstin: '29', address: 'Anna' }, en)).toEqual(['your company name', 'a correct GSTIN', 'your business address (at least 10 letters)']);
  });

  it('names the required papers that are missing, not the optional one', () => {
    expect(papersMissing({ gstin_certificate: true, pan_card: false }, en)).toEqual(['Company PAN card', 'Cancelled cheque']);
    expect(papersMissing({ gstin_certificate: true, pan_card: true, cancelled_cheque: true }, en)).toEqual([]);
  });
});
