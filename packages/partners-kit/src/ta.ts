import type { Dictionary } from './en';
import { auctionsWords } from './words/auctions.ta';
import { commonWords } from './words/common.ta';
import { homeWords } from './words/home.ta';
import { signupWords } from './words/signup.ta';

/**
 * Every word on the Trust Partners site and app, in Tamil. Simple, spoken-style Tamil for shop owners, keeping the English
 * words dealers use (RC, PAN, GSTIN, OTP). A native speaker should review it before launch. The words are in `words/`.
 */
export const ta: Dictionary = { ...commonWords, ...signupWords, ...homeWords, ...auctionsWords };
