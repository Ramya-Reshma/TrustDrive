import { existsSync, readFileSync } from 'node:fs';
import { extname, isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { repoRoot } from './config';

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a colour like #1f9d3a');

const schema = z.object({
  /**
   * Optional logo (PNG, JPEG, WebP or SVG) drawn inside the cover. Relative paths are from the repository root. When
   * empty or missing, the cover is a plain panel with the TrustDrive wordmark in text.
   */
  PLATE_BRAND_LOGO_PATH: z.string().default('apps/web/public/brand/trust-drive-logo.png'),
  /** Panel colour (fully opaque). */
  PLATE_BRAND_BACKGROUND: hex.default('#ffffff'),
  /** Wordmark colours: first word (e.g. "TRUST") and second word (e.g. "DRIVE"), and the border. */
  PLATE_BRAND_TEXT_COLOR: hex.default('#111111'),
  PLATE_BRAND_ACCENT_COLOR: hex.default('#1f9d3a'),
  PLATE_BRAND_BORDER_COLOR: hex.default('#111111'),
  /** Wordmark text, as two words: "TRUST DRIVE" renders TRUST in the text colour and DRIVE in the accent colour. */
  PLATE_BRAND_TEXT: z.string().min(1).max(40).default('TRUST DRIVE'),
  /** Output quality for JPEG and WebP results (PNG stays lossless). */
  PLATE_OUTPUT_JPEG_QUALITY: z.coerce.number().int().min(60).max(100).default(92),
  PLATE_OUTPUT_WEBP_QUALITY: z.coerce.number().int().min(60).max(100).default(90),
});

export interface BrandLogo {
  body: Buffer;
  mime: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/svg+xml';
}

export interface PlateMaskConfig {
  logo: BrandLogo | null;
  background: string;
  textColor: string;
  accentColor: string;
  borderColor: string;
  text: string;
  jpegQuality: number;
  webpQuality: number;
}

const LOGO_MIME: Record<string, BrandLogo['mime']> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml' };

/** Reads the PLATE_BRAND_* / PLATE_OUTPUT_* variables and loads the logo file once, if there is one. */
export function loadPlateMaskConfig(env: NodeJS.ProcessEnv = process.env): PlateMaskConfig {
  const picked = Object.fromEntries(Object.entries(env).filter(([k, v]) => (k.startsWith('PLATE_BRAND_') || k.startsWith('PLATE_OUTPUT_')) && v !== undefined));
  const parsed = schema.safeParse(picked);
  if (!parsed.success) {
    throw new Error(`Invalid plate masking configuration: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'config'}: ${i.message}`).join('; ')}`);
  }
  const c = parsed.data;
  let logo: BrandLogo | null = null;
  if (c.PLATE_BRAND_LOGO_PATH.trim() !== '') {
    const path = isAbsolute(c.PLATE_BRAND_LOGO_PATH) ? c.PLATE_BRAND_LOGO_PATH : join(repoRoot(), c.PLATE_BRAND_LOGO_PATH);
    const mime = LOGO_MIME[extname(path).toLowerCase()];
    if (existsSync(path)) {
      if (!mime) throw new Error('Invalid plate masking configuration: PLATE_BRAND_LOGO_PATH must be a PNG, JPEG, WebP or SVG file');
      logo = { body: readFileSync(path), mime };
    }
  }
  return {
    logo,
    background: c.PLATE_BRAND_BACKGROUND,
    textColor: c.PLATE_BRAND_TEXT_COLOR,
    accentColor: c.PLATE_BRAND_ACCENT_COLOR,
    borderColor: c.PLATE_BRAND_BORDER_COLOR,
    text: c.PLATE_BRAND_TEXT,
    jpegQuality: c.PLATE_OUTPUT_JPEG_QUALITY,
    webpQuality: c.PLATE_OUTPUT_WEBP_QUALITY,
  };
}
