import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Put, Query, Req, Res } from '@nestjs/common';
import { uploadSlotBody, type UploadSlotBody } from '@trust-drive/contracts';
import type { Request, Response } from 'express';
import { createReadStream, existsSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { APP_CONFIG, type AppConfig } from '../config/env';
import { AppError, Errors } from '../common/errors';
import { CurrentActor, Public } from '../common/request-context';
import { zp } from '../common/zod.pipe';
import type { Actor } from '../identity/actor';
import { MediaService } from './media.service';
import { LocalStorage, STORAGE, type Bucket, type Storage } from './storage';

@Controller('media')
export class MediaController {
  constructor(private readonly media: MediaService) {}

  @Post('upload-slots')
  @HttpCode(200)
  async slot(@CurrentActor() actor: Actor, @Body(zp(uploadSlotBody)) body: UploadSlotBody) {
    return { data: await this.media.createSlot(actor, body) };
  }

  @Post(':id/complete')
  @HttpCode(200)
  async complete(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.media.complete(actor, id) };
  }

  @Get(':id/url')
  async url(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.media.downloadUrl(actor, id) };
  }
}

/**
 * Development stand-in for presigned R2 URLs: accepts the signed PUT/GET that LocalStorage issues.
 * Only mounted when STORAGE_DRIVER=local (refused in production by config validation).
 */
@Controller('dev-storage')
export class DevStorageController {
  constructor(
    @Inject(STORAGE) private readonly storage: Storage,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {}

  private local(): LocalStorage {
    if (!(this.storage instanceof LocalStorage) || this.cfg.isProduction) throw Errors.notFound('Route');
    return this.storage;
  }

  @Public()
  @Put(':key')
  @HttpCode(200)
  put(@Param('key') key: string, @Query() q: Record<string, string>, @Req() req: Request) {
    const s = this.local();
    const bucket = q.bucket as Bucket;
    const exp = Number(q.exp);
    if (!q.sig || !s.verify(['PUT', bucket, key, q.mime ?? '', q.bytes ?? '', q.sha256 ?? '', q.exp ?? ''], q.sig)) {
      throw new AppError('FORBIDDEN', 403, 'Invalid upload signature');
    }
    if (!Number.isFinite(exp) || exp * 1000 < Date.now()) throw new AppError('FORBIDDEN', 403, 'Upload URL expired');
    if (req.header('content-type') !== q.mime) throw new AppError('UPLOAD_MISMATCH', 422, 'Content-Type does not match the signed upload');
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || body.length !== Number(q.bytes)) throw new AppError('UPLOAD_MISMATCH', 422, 'Body size does not match');
    if (createHash('sha256').update(body).digest('hex') !== q.sha256) throw new AppError('UPLOAD_MISMATCH', 422, 'Checksum does not match');
    const path = s.pathFor(bucket, key);
    s.ensureDir(path);
    writeFileSync(path, body);
    return { ok: true };
  }

  /** Public bucket (published listing photos): no signature, like a CDN. */
  @Public()
  @Get('public/:key')
  getPublic(@Param('key') key: string, @Res() res: Response) {
    const s = this.local();
    const path = s.pathFor('public', key);
    if (!existsSync(path)) throw Errors.notFound('Object');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    createReadStream(path).pipe(res);
  }

  @Public()
  @Get(':key')
  get(@Param('key') key: string, @Query() q: Record<string, string>, @Res() res: Response) {
    const s = this.local();
    const bucket = q.bucket as Bucket;
    if (!q.sig || !s.verify(['GET', bucket, key, q.exp ?? ''], q.sig) || Number(q.exp) * 1000 < Date.now()) {
      throw new AppError('FORBIDDEN', 403, 'Invalid or expired download URL');
    }
    const path = s.pathFor(bucket, key);
    if (!existsSync(path)) throw Errors.notFound('Object');
    createReadStream(path).pipe(res);
  }
}
