import { describe, expect, it } from 'vitest';
import { sseReader } from './sse';

describe('sseReader', () => {
  it('puts events together however the text is cut', () => {
    const text = 'id: 1\ndata: {"a":1}\n\n: ping\n\ndata: {"b":\r\ndata: 2}\r\n\r\ndata: late';
    for (const size of [1, 3, 7, 100]) {
      const got: string[] = [];
      const read = sseReader((d) => got.push(d));
      for (let i = 0; i < text.length; i += size) read(text.slice(i, i + size));
      expect(got).toEqual(['{"a":1}', '{"b":\n2}']);
    }
  });
});
