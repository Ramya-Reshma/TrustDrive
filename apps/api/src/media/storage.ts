import { CopyObjectCommand, HeadObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { AppConfig } from '../config/env';

export type Bucket = 'private' | 'public';

export interface PresignedUpload {
  url: string;
  headers: Record<string, string>;
  expiresAt: Date;
}

/** Object storage port. Implementations: local disk (dev/test) and S3-compatible (Cloudflare R2). */
export interface Storage {
  presignUpload(bucket: Bucket, key: string, mime: string, bytes: number, sha256Hex: string, ttlSeconds: number): Promise<PresignedUpload>;
  presignDownload(bucket: Bucket, key: string, ttlSeconds: number): Promise<string>;
  /** Size and (when the backend can provide it) SHA-256 of a stored object, or null if absent. */
  stat(bucket: Bucket, key: string): Promise<{ bytes: number; sha256Hex: string | null } | null>;
  /** Server-side copy (used to publish approved photos from the private to the public bucket). */
  copy(from: { bucket: Bucket; key: string }, to: { bucket: Bucket; key: string }): Promise<void>;
  /** Permanent URL of an object in the public bucket (CDN in production). */
  publicUrl(key: string): string;
  /** Whole object (used for image hashing of inspection photos; files are a few MB). */
  read(bucket: Bucket, key: string): Promise<Buffer | null>;
  /** Writes an object the server made itself (public photo copies without file metadata). */
  put(bucket: Bucket, key: string, body: Buffer, mime: string): Promise<void>;
}
export const STORAGE = Symbol('STORAGE');

// ------------------------------------------------------------------ local (development only)
export class LocalStorage implements Storage {
  readonly root: string;
  constructor(
    rootDir: string,
    private readonly baseUrl: string,
    private readonly secret: string,
    private readonly publicBase?: string,
  ) {
    this.root = resolve(rootDir);
  }

  async copy(from: { bucket: Bucket; key: string }, to: { bucket: Bucket; key: string }) {
    const target = this.pathFor(to.bucket, to.key);
    this.ensureDir(target);
    copyFileSync(this.pathFor(from.bucket, from.key), target);
  }

  publicUrl(key: string): string {
    return this.publicBase ? `${this.publicBase.replace(/\/$/, '')}/${key}` : `${this.baseUrl}/v1/dev-storage/public/${encodeURIComponent(key)}`;
  }

  pathFor(bucket: Bucket, key: string): string {
    const p = resolve(this.root, bucket, key);
    if (!p.startsWith(this.root)) throw new Error('Invalid object key');
    return p;
  }

  sign(parts: string[]): string {
    return createHmac('sha256', this.secret).update(parts.join('\n')).digest('hex');
  }

  verify(parts: string[], sig: string): boolean {
    const expected = Buffer.from(this.sign(parts), 'hex');
    const given = Buffer.from(sig, 'hex');
    return expected.length === given.length && timingSafeEqual(expected, given);
  }

  async presignUpload(bucket: Bucket, key: string, mime: string, bytes: number, sha256Hex: string, ttlSeconds: number) {
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    const sig = this.sign(['PUT', bucket, key, mime, String(bytes), sha256Hex, String(exp)]);
    const q = new URLSearchParams({ bucket, mime, bytes: String(bytes), sha256: sha256Hex, exp: String(exp), sig });
    return {
      url: `${this.baseUrl}/v1/dev-storage/${encodeURIComponent(key)}?${q}`,
      headers: { 'content-type': mime },
      expiresAt: new Date(exp * 1000),
    };
  }

  async presignDownload(bucket: Bucket, key: string, ttlSeconds: number) {
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    const sig = this.sign(['GET', bucket, key, String(exp)]);
    const q = new URLSearchParams({ bucket, exp: String(exp), sig });
    return `${this.baseUrl}/v1/dev-storage/${encodeURIComponent(key)}?${q}`;
  }

  async stat(bucket: Bucket, key: string) {
    const p = this.pathFor(bucket, key);
    if (!existsSync(p)) return null;
    const hash = createHash('sha256');
    await new Promise<void>((ok, fail) => createReadStream(p).on('data', (c) => hash.update(c)).on('end', () => ok()).on('error', fail));
    return { bytes: statSync(p).size, sha256Hex: hash.digest('hex') };
  }

  async read(bucket: Bucket, key: string) {
    const p = this.pathFor(bucket, key);
    return existsSync(p) ? readFileSync(p) : null;
  }

  async put(bucket: Bucket, key: string, body: Buffer) {
    const target = this.pathFor(bucket, key);
    this.ensureDir(target);
    writeFileSync(target, body);
  }

  ensureDir(p: string) {
    mkdirSync(dirname(p), { recursive: true });
  }
}

// ------------------------------------------------------------------ S3-compatible (R2)
export class S3Storage implements Storage {
  private readonly client: S3Client;
  constructor(private readonly cfg: AppConfig) {
    this.client = new S3Client({
      region: cfg.S3_REGION,
      endpoint: cfg.S3_ENDPOINT || undefined,
      credentials: { accessKeyId: cfg.S3_ACCESS_KEY_ID ?? '', secretAccessKey: cfg.S3_SECRET_ACCESS_KEY ?? '' },
    });
  }
  private bucketName(b: Bucket) {
    return b === 'public' ? this.cfg.S3_BUCKET_PUBLIC : this.cfg.S3_BUCKET_PRIVATE;
  }
  async presignUpload(bucket: Bucket, key: string, mime: string, bytes: number, sha256Hex: string, ttlSeconds: number) {
    const checksum = Buffer.from(sha256Hex, 'hex').toString('base64');
    const cmd = new PutObjectCommand({
      Bucket: this.bucketName(bucket),
      Key: key,
      ContentType: mime,
      ContentLength: bytes,
      ChecksumSHA256: checksum,
    });
    const url = await getSignedUrl(this.client, cmd, { expiresIn: ttlSeconds, unhoistableHeaders: new Set(['x-amz-checksum-sha256']) });
    return {
      url,
      headers: { 'content-type': mime, 'x-amz-checksum-sha256': checksum },
      expiresAt: new Date(Date.now() + ttlSeconds * 1000),
    };
  }
  async presignDownload(bucket: Bucket, key: string, ttlSeconds: number) {
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.bucketName(bucket), Key: key }), { expiresIn: ttlSeconds });
  }
  async copy(from: { bucket: Bucket; key: string }, to: { bucket: Bucket; key: string }) {
    await this.client.send(
      new CopyObjectCommand({ Bucket: this.bucketName(to.bucket), Key: to.key, CopySource: `${this.bucketName(from.bucket)}/${encodeURIComponent(from.key)}` }),
    );
  }
  publicUrl(key: string): string {
    if (!this.cfg.PUBLIC_MEDIA_BASE_URL) throw new Error('PUBLIC_MEDIA_BASE_URL is required with STORAGE_DRIVER=s3');
    return `${this.cfg.PUBLIC_MEDIA_BASE_URL.replace(/\/$/, '')}/${key}`;
  }
  async put(bucket: Bucket, key: string, body: Buffer, mime: string) {
    await this.client.send(new PutObjectCommand({ Bucket: this.bucketName(bucket), Key: key, Body: body, ContentType: mime }));
  }
  async read(bucket: Bucket, key: string) {
    try {
      const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucketName(bucket), Key: key }));
      return res.Body ? Buffer.from(await res.Body.transformToByteArray()) : null;
    } catch (err) {
      if ((err as { name?: string }).name === 'NoSuchKey') return null;
      throw err;
    }
  }
  async stat(bucket: Bucket, key: string) {
    try {
      const head = await this.client.send(new HeadObjectCommand({ Bucket: this.bucketName(bucket), Key: key, ChecksumMode: 'ENABLED' }));
      const sha = head.ChecksumSHA256 ? Buffer.from(head.ChecksumSHA256, 'base64').toString('hex') : null;
      return { bytes: Number(head.ContentLength ?? 0), sha256Hex: sha };
    } catch (err) {
      if ((err as { name?: string }).name === 'NotFound') return null;
      throw err;
    }
  }
}

export function createStorage(cfg: AppConfig): Storage {
  if (cfg.STORAGE_DRIVER === 's3') return new S3Storage(cfg);
  return new LocalStorage(cfg.STORAGE_LOCAL_DIR, cfg.PUBLIC_API_BASE_URL, cfg.STORAGE_SIGNING_SECRET, cfg.PUBLIC_MEDIA_BASE_URL);
}
