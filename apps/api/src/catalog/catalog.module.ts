import { Controller, Get, Inject, Injectable, Module, Param, ParseUUIDPipe } from '@nestjs/common';
import type { CityView, MakeView, ModelView, SellCarBody, SubmittedCar, VariantView } from '@trust-drive/contracts';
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
      .select(['id', 'make_id', 'name', 'slug', 'body_type', 'launch_year', 'discontinued_year', 'fuels', 'is_popular'])
      .where('make_id', '=', make.id)
      .orderBy('name')
      .execute();
  }

  async variants(modelId: string): Promise<VariantView[]> {
    return this.db.selectFrom('vehicle.variants').select(['id', 'name']).where('model_id', '=', modelId).orderBy('position').orderBy('name').execute();
  }

  /** Checks that the chosen brand, model and variant belong together, and gives their ids and names. */
  async resolveCar(db: DbOrTrx, car: SellCarBody, kmFrom: number): Promise<{ makeId: string | null; modelId: string | null; variantId: string | null; submitted: SubmittedCar }> {
    if (car.mfg_year > new Date().getFullYear()) throw Errors.validation('The manufacturing year is in the future');
    if (car.km_to !== null && car.km_to <= kmFrom) throw Errors.validation('Choose the kilometres again');
    const make = car.make_slug ? await db.selectFrom('vehicle.makes').select(['id', 'name']).where('slug', '=', car.make_slug).executeTakeFirst() : undefined;
    if (car.make_slug && !make) throw Errors.validation('Choose the brand again');
    const model = car.model_id && make ? await db.selectFrom('vehicle.models').select(['id', 'name']).where('id', '=', car.model_id).where('make_id', '=', make.id).executeTakeFirst() : undefined;
    if (car.model_id && !model) throw Errors.validation('Choose the model again');
    const variant = car.variant_id && model ? await db.selectFrom('vehicle.variants').select(['id', 'name']).where('id', '=', car.variant_id).where('model_id', '=', model.id).executeTakeFirst() : undefined;
    if (car.variant_id && !variant) throw Errors.validation('Choose the variant again');
    return {
      makeId: make?.id ?? null,
      modelId: model?.id ?? null,
      variantId: variant?.id ?? null,
      submitted: {
        make: make?.name ?? car.make_other!,
        model: model?.name ?? car.model_other!,
        variant: variant?.name ?? car.variant_other ?? null,
        mfg_year: car.mfg_year,
        fuel: car.fuel,
        transmission: car.transmission,
        owner: car.owner,
        km_from: kmFrom,
        km_to: car.km_to,
        sell_when: car.sell_when,
      },
    };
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

  @Public()
  @Get('catalog/models/:id/variants')
  async variants(@Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.catalog.variants(id) };
  }
}

@Module({ controllers: [CatalogController], providers: [CatalogService], exports: [CatalogService] })
export class CatalogModule {}
