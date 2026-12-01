// Shared helpers for the local database scripts. No dependencies beyond Node.
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { homedir } from 'node:os';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const ENV_PATH = resolve(ROOT, '.env');
// Kept outside the repository on purpose: cloud-synced folders (OneDrive, Dropbox) can corrupt
// live database files. Override with PG_DATA_DIR.
export const DATA_DIR = process.env.PG_DATA_DIR ? resolve(process.env.PG_DATA_DIR) : resolve(homedir(), '.trust-drive', 'pg16');

export function parseEnv(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    const hash = value.indexOf(' #');
    if (hash >= 0) value = value.slice(0, hash).trim();
    out[key] = value;
  }
  return out;
}

/** Creates .env from .env.example (random secrets, ${VAR} expanded) if it does not exist. */
export function ensureEnvFile() {
  if (existsSync(ENV_PATH)) return false;
  const example = readFileSync(resolve(ROOT, '.env.example'), 'utf8');
  const secret = (bytes = 24) => randomBytes(bytes).toString('base64url');
  const values = {};
  const lines = example.split(/\r?\n/).map((raw) => {
    const line = raw.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) return raw;
    const eq = raw.indexOf('=');
    const key = raw.slice(0, eq).trim();
    let value = raw.slice(eq + 1);
    if (value.includes('<generated>')) {
      const generated = key === 'MFA_ENCRYPTION_KEY' ? randomBytes(32).toString('base64') : secret();
      value = value.replace('<generated>', generated);
    }
    value = value.replace(/\$\{(\w+)\}/g, (_, name) => values[name] ?? '');
    values[key] = value.split(' #')[0].trim();
    return `${key}=${value}`;
  });
  writeFileSync(ENV_PATH, lines.join('\n'), { encoding: 'utf8' });
  return true;
}

export function loadEnv() {
  if (!existsSync(ENV_PATH)) throw new Error('.env not found. Run `pnpm db:setup` first.');
  return parseEnv(readFileSync(ENV_PATH, 'utf8'));
}
