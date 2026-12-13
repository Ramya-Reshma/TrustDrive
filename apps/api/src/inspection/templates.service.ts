import { Inject, Injectable } from '@nestjs/common';
import type { TemplateView } from '@trust-drive/contracts';
import type { InspectionTemplate, Severity, TyrePosition } from '@trust-drive/domain';
import { DB, type Db, type DbOrTrx } from '../db/database';
import { Errors } from '../common/errors';

export interface LoadedTemplate {
  domain: InspectionTemplate;
  view: TemplateView;
  /** item code → checklist_items.id */
  itemIds: Map<string, string>;
}

/**
 * Checklist templates are immutable once published (a change is a new version), so loaded
 * templates are cached by id for the life of the process.
 */
@Injectable()
export class TemplatesService {
  private readonly cache = new Map<string, LoadedTemplate>();

  constructor(@Inject(DB) private readonly db: Db) {}

  async publishedId(db: DbOrTrx, code: string): Promise<string> {
    const t = await db
      .selectFrom('inspection.checklist_templates')
      .select('id')
      .where('code', '=', code)
      .where('status', '=', 'published')
      .executeTakeFirst();
    if (!t) throw Errors.validation(`No published checklist template "${code}"`);
    return t.id;
  }

  async load(templateId: string): Promise<LoadedTemplate> {
    const cached = this.cache.get(templateId);
    if (cached) return cached;
    const t = await this.db.selectFrom('inspection.checklist_templates').selectAll().where('id', '=', templateId).executeTakeFirst();
    if (!t) throw Errors.notFound('Template');
    const [sections, items, shots] = await Promise.all([
      this.db.selectFrom('inspection.checklist_sections').selectAll().where('template_id', '=', templateId).orderBy('position').execute(),
      this.db
        .selectFrom('inspection.checklist_items as i')
        .innerJoin('inspection.checklist_sections as s', 's.id', 'i.section_id')
        .select(['i.id', 'i.code', 'i.label', 'i.input_type', 'i.required', 'i.weight', 'i.red_flag', 'i.requires_photo_on', 's.code as section', 's.position as sp', 'i.position as ip'])
        .where('i.template_id', '=', templateId)
        .orderBy('s.position')
        .orderBy('i.position')
        .execute(),
      this.db.selectFrom('inspection.shot_requirements').selectAll().where('template_id', '=', templateId).orderBy('position').execute(),
    ]);
    const tyres = await this.db.selectFrom('inspection.template_tyre_positions').select(['position', 'required']).where('template_id', '=', templateId).orderBy('sort').execute();
    const view: TemplateView = {
      id: t.id,
      code: t.code,
      version: t.version,
      sections: sections.map((s) => ({ code: s.code, label: s.label, weight: s.weight })),
      items: items.map((i) => ({
        code: i.code,
        section: i.section,
        label: i.label,
        input_type: i.input_type,
        required: i.required,
        weight: i.weight,
        red_flag: i.red_flag,
        requires_photo_on: i.requires_photo_on as ('ok' | 'minor' | 'major' | 'na')[],
      })),
      shots: shots.map((s) => ({ code: s.code, label: s.label, required: s.required })),
      tyre_readings_required: t.tyre_readings_required,
      tyre_positions: tyres.map((p) => ({ position: p.position, required: p.required })),
    };
    const loaded: LoadedTemplate = {
      view,
      itemIds: new Map(items.map((i) => [i.code, i.id])),
      domain: {
        id: t.id,
        code: t.code,
        version: t.version,
        sections: view.sections,
        items: view.items.map((i) => ({
          code: i.code,
          section: i.section,
          label: i.label,
          inputType: i.input_type,
          required: i.required,
          weight: i.weight,
          redFlag: i.red_flag,
          requiresPhotoOn: i.requires_photo_on as Severity[],
        })),
        shots: view.shots,
        tyreReadingsRequired: t.tyre_readings_required,
        requiredTyres: tyres.filter((p) => p.required).map((p) => p.position as TyrePosition),
      },
    };
    if (t.status !== 'draft') this.cache.set(templateId, loaded);
    return loaded;
  }
}
