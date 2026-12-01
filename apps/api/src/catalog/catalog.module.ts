import { Controller, Get, Inject, Injectable, Module, Param } from '@nestjs/common';
import type { CityView, MakeView, ModelView } from '@trust-drive/contracts';
import { DB, type Db, type DbOrTrx } from '../db/database';
import { Errors } from '../common/errors';
import { Public } from '../common/request-context';

@Injectable()
export class CatalogService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async cities(): Promise<CityView[]> {
    return this.db.selectFrom('vehicle.cities').select(['id', 'name', 'slug', 'state']).where('active', '=', true).orderBy('name').execute();
  }

  async cityBySlug(db: DbOrTrx, slug: string): Promise<CityView> {
    const city = await db.selectFrom('vehicle.cities').select(['id', 'name', 'slug', 'state']).where('slug', '=', slug).where('active', '=', true).executeTakeFirst();
    if (!city) throw Errors.validation(`We don't operate in "${slug}" yet`);
    return city;
  }

  async hubs(): Promise<{ id: string; name: string; city_id: string; city: string }[]> {
    return this.db
      .selectFrom('vehicle.hubs as h')
      .innerJoin('vehicle.cities as c', 'c.id', 'h.city_id')
      .select(['h.id', 'h.name', 'h.city_id', 'c.name as city'])
      .where('h.active', '=', true)
      .orderBy('c.name')
      .orderBy('h.name')
      .execute();
  }

  async makes(): Promise<MakeView[]> {
    return this.db.selectFrom('vehicle.makes').select(['id', 'name', 'slug']).orderBy('name').execute();
  }

  async models(makeSlug: string): Promise<ModelView[]> {
    const make = await this.db.selectFrom('vehicle.makes').select('id').where('slug', '=', makeSlug).executeTakeFirst();
    if (!make) throw Errors.notFound('Make');
    return this.db
      .selectFrom('vehicle.models')
      .select(['id', 'make_id', 'name', 'slug', 'body_type'])
      .where('make_id', '=', make.id)
      .orderBy('name')
      .execute();
  }
}

@Controller('public')
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Public()
  @Get('cities')
  async cities() {
    return { data: await this.catalog.cities() };
  }

  @Public()
  @Get('hubs')
  async hubs() {
    return { data: await this.catalog.hubs() };
  }

  @Public()
  @Get('catalog/makes')
  async makes() {
    return { data: await this.catalog.makes() };
  }

  @Public()
  @Get('catalog/makes/:slug/models')
  async models(@Param('slug') slug: string) {
    return { data: await this.catalog.models(slug) };
  }
}

@Module({ controllers: [CatalogController], providers: [CatalogService], exports: [CatalogService] })
export class CatalogModule {}
