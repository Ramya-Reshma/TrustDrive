import { describe, expect, it } from 'vitest';
import { en } from './en';
import { ta } from './ta';
import { auctionsWords } from './words/auctions.en';
import { commonWords } from './words/common.en';
import { homeWords } from './words/home.en';
import { signupWords } from './words/signup.en';

const TAMIL = /[஀-௿]/;
/** Lines that are the same in both languages on purpose: the product name and the date settings. */
const SAME_IN_BOTH = new Set(['brand', 'locale', 'kit.locale']);
/** A line without any letters (an amount, "8/10") reads the same in every language. */
const LETTERS = /\p{L}/u;

type Leaf = { path: string; value: unknown };
function leaves(node: unknown, path = ''): Leaf[] {
  if (node !== null && typeof node === 'object') return Object.entries(node as Record<string, unknown>).flatMap(([k, v]) => leaves(v, path ? `${path}.${k}` : k));
  return [{ path, value: node }];
}
/** What a line says, filling in sample words for the ones it is given. */
function say(value: unknown): string {
  if (typeof value !== 'function') return String(value);
  return String((value as (...a: unknown[]) => unknown)(...Array.from({ length: value.length }, () => 2)));
}

describe('Partners dictionary', () => {
  const english = leaves(en);
  const tamil = new Map(leaves(ta).map((l) => [l.path, l.value]));

  it('has every English line in Tamil, of the same kind, and nothing extra', () => {
    expect([...tamil.keys()].sort()).toEqual(english.map((l) => l.path).sort());
    for (const { path, value } of english) expect(typeof tamil.get(path), path).toBe(typeof value);
  });

  it('keeps each block of words in one file, because joining the files would silently drop the other one', () => {
    const blocks = [commonWords, signupWords, homeWords, auctionsWords].flatMap((words) => Object.keys(words));
    expect(blocks.filter((name, i) => blocks.indexOf(name) !== i)).toEqual([]);
    expect(Object.keys(en).sort()).toEqual([...blocks].sort());
  });

  it('leaves no line empty', () => {
    for (const { path, value } of english) {
      expect(say(value).trim(), path).not.toBe('');
      expect(say(tamil.get(path)).trim(), path).not.toBe('');
    }
  });

  it('writes every Tamil line in Tamil', () => {
    const notTamil = [...tamil].filter(([path, value]) => !SAME_IN_BOTH.has(path) && LETTERS.test(say(value)) && !TAMIL.test(say(value))).map(([path]) => path);
    expect(notTamil).toEqual([]);
  });
});
