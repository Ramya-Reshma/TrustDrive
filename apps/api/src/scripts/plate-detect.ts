/**
 * DEVELOPMENT TOOL: runs plate detection on photos from the command line (no server, database or storage).
 *
 *   pnpm --filter @trust-drive/api run plate:detect -- <photo> [<photo> ...]
 *
 * Prints one JSON result per photo (boxes, confidences, status, timing). It never reads plate characters.
 * Use only sample or consented photos; never commit real customer photos.
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { loadPlateDetectionConfig, PlateDetector } from '../plate-masking';

async function main() {
  const files = process.argv.slice(2).filter((a) => a !== '--');
  if (files.length === 0) {
    console.error('Usage: plate:detect -- <photo> [<photo> ...]');
    process.exit(2);
  }
  const detector = new PlateDetector(loadPlateDetectionConfig());
  for (const f of files) {
    const result = await detector.detect(readFileSync(f));
    console.log(JSON.stringify({ file: basename(f), ...result }, null, 2));
  }
  await detector.close();
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
