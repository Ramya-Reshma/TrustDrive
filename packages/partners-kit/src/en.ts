import { auctionsWords } from './words/auctions.en';
import { commonWords } from './words/common.en';
import { homeWords } from './words/home.en';
import { signupWords } from './words/signup.en';

/**
 * Every word on the Trust Partners site and app, in English. `ta.ts` has the same keys in Tamil; a test fails if one is missing.
 * Amounts and time limits are passed in by the screens, never typed here. The words themselves are in `words/`, one file for each
 * part of the app, so that people working on different parts do not edit the same file.
 */
export const en = { ...commonWords, ...signupWords, ...homeWords, ...auctionsWords };

export type Dictionary = typeof en;
