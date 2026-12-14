/**
 * Downloads the approved plate detection model (docs/plate-masking/01-model-selection.md) and checks its SHA-256.
 *
 *   pnpm --filter @trust-drive/api run plate:download-model
 *
 * Saves to PLATE_MODEL_PATH (default models/plate/…, git-ignored). Does nothing when the file is already there with
 * the right checksum; refuses (and deletes the partial file) when the checksum differs. Model weights never go into git.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEFAULT_PLATE_MODEL, loadPlateDetectionConfig } from '../plate-masking';

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

async function main() {
  const cfg = loadPlateDetectionConfig();
  const target = cfg.modelPath;
  if (existsSync(target) && sha256(readFileSync(target)) === DEFAULT_PLATE_MODEL.sha256) {
    console.log(`Model already present and verified: ${target}`);
    return;
  }
  console.log(`Downloading ${DEFAULT_PLATE_MODEL.url}`);
  const res = await fetch(DEFAULT_PLATE_MODEL.url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
  const body = Buffer.from(await res.arrayBuffer());
  const got = sha256(body);
  if (got !== DEFAULT_PLATE_MODEL.sha256) throw new Error(`Checksum mismatch (expected ${DEFAULT_PLATE_MODEL.sha256}, got ${got}); nothing was saved`);
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.part`;
  writeFileSync(tmp, body);
  try {
    renameSync(tmp, target);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  console.log(`Saved and verified (${(body.length / 1048576).toFixed(1)} MB): ${target}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
