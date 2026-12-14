import { Body, Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { CurrentActor, Meta, RequirePermission, type RequestMeta } from '../common/request-context';
import { zp } from '../common/zod.pipe';
import type { Actor } from '../identity/actor';
import { MediaModule } from '../media/media.module';
import { PlateMaskService } from './plate-mask.service';

const point = z.object({ x: z.number().finite(), y: z.number().finite() });
const listQuery = z.object({
  status: z.enum(['pending', 'processing', 'processed', 'manual_review', 'failed', 'public_approved']).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});
const versionBody = z.object({ row_version: z.number().int().min(1) });
const approveBody = versionBody.extend({ note: z.string().trim().max(500).nullish() });
const rejectBody = versionBody.extend({ note: z.string().trim().min(3).max(500) });
const correctBody = versionBody.extend({
  regions: z.array(z.tuple([point, point, point, point])).max(10),
  confirmed_no_plate: z.boolean().optional(),
});

/** Back office: review masked photos (raw original beside the masked copy), approve, reject, retry, correct. */
@Controller('ops/plate-masks')
export class PlateMaskController {
  constructor(private readonly masks: PlateMaskService) {}

  @RequirePermission('media.plate_mask.review')
  @Get()
  async list(@CurrentActor() a: Actor, @Query(zp(listQuery)) q: z.infer<typeof listQuery>) {
    return this.masks.list(a, q);
  }

  @RequirePermission('media.plate_mask.review')
  @Get(':id')
  async view(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.masks.view(a, id) };
  }

  @RequirePermission('media.plate_mask.review')
  @Post(':id/approve')
  @HttpCode(200)
  async approve(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(approveBody)) b: z.infer<typeof approveBody>, @Meta() m: RequestMeta) {
    return { data: await this.masks.approve(a, id, b, m) };
  }

  @RequirePermission('media.plate_mask.review')
  @Post(':id/reject')
  @HttpCode(200)
  async reject(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(rejectBody)) b: z.infer<typeof rejectBody>, @Meta() m: RequestMeta) {
    return { data: await this.masks.reject(a, id, b, m) };
  }

  @RequirePermission('media.plate_mask.review')
  @Post(':id/retry')
  @HttpCode(200)
  async retry(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(versionBody)) b: z.infer<typeof versionBody>, @Meta() m: RequestMeta) {
    return { data: await this.masks.retry(a, id, b, m) };
  }

  @RequirePermission('media.plate_mask.review')
  @Post(':id/correct')
  @HttpCode(200)
  async correct(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(correctBody)) b: z.infer<typeof correctBody>, @Meta() m: RequestMeta) {
    return { data: await this.masks.correct(a, id, b, m) };
  }
}

@Module({
  imports: [MediaModule],
  controllers: [PlateMaskController],
  providers: [PlateMaskService],
  exports: [PlateMaskService],
})
export class PlateMaskModule {}
