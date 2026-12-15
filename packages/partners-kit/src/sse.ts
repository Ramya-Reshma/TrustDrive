/**
 * Reads Server-Sent Events from pieces of text as they arrive. A phone app has no EventSource, so it reads the stream
 * itself; a piece can end in the middle of an event.
 */
export function sseReader(onData: (data: string) => void): (chunk: string) => void {
  let rest = '';
  return (chunk) => {
    rest = (rest + chunk).replace(/\r\n/g, '\n');
    for (let end = rest.indexOf('\n\n'); end >= 0; end = rest.indexOf('\n\n')) {
      const data = rest
        .slice(0, end)
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).replace(/^ /, ''))
        .join('\n');
      rest = rest.slice(end + 2);
      if (data) onData(data);
    }
  };
}
