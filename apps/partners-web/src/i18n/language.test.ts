import { describe, expect, it } from 'vitest';
import { headerLanguages, initialLanguage, languageOnSignIn } from './language';

describe('the language shown before sign-in', () => {
  it('keeps an earlier choice over the phone language', () => {
    expect(initialLanguage('en', ['ta-IN'])).toBe('en');
    expect(initialLanguage('ta', ['en-IN'])).toBe('ta');
  });

  it('starts in Tamil on a phone set to Tamil, else English', () => {
    expect(initialLanguage(null, ['ta-IN', 'en'])).toBe('ta');
    expect(initialLanguage(undefined, ['en-IN'])).toBe('en');
    expect(initialLanguage('fr', [])).toBe('en');
  });

  it('reads the languages the browser asks for', () => {
    expect(headerLanguages('ta-IN,ta;q=0.9, en;q=0.8')).toEqual(['ta-IN', 'ta', 'en']);
    expect(headerLanguages(null)).toEqual([]);
  });
});

describe('the language once the account is known', () => {
  it('uses the account language over this device when nothing new was chosen here', () => {
    expect(languageOnSignIn('ta', 'en', 'en', false)).toEqual({ use: 'ta', save: false });
  });

  it('sends a choice made before signing in to the account', () => {
    expect(languageOnSignIn('ta', 'en', 'en', true)).toEqual({ use: 'en', save: true });
    expect(languageOnSignIn('en', 'en', 'en', true)).toEqual({ use: 'en', save: false });
    expect(languageOnSignIn(null, 'en', 'en', false)).toEqual({ use: 'en', save: true });
  });

  it('records a Tamil phone on a new account, but not an untouched English default', () => {
    expect(languageOnSignIn(null, 'ta', null, false)).toEqual({ use: 'ta', save: true });
    expect(languageOnSignIn(null, 'en', null, false)).toEqual({ use: 'en', save: false });
  });
});
