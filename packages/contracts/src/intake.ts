/** Cars an inspector adds in the field, and the office's decision on each (docs/plans/launch-partners.md). */
import { z } from 'zod';

const uuid = z.string().uuid();
export const INTAKE_FUELS = ['petrol', 'diesel', 'cng', 'electric', 'hybrid'] as const;
export const INTAKE_TRANSMISSIONS = ['manual', 'automatic'] as const;
export const INTAKE_CONDITIONS = ['ok', 'minor', 'major'] as const;

export const intakeCarBody = z
  .object({
    /** Made on the phone: sending the same car again (weak network) adds nothing twice. */
    id: uuid,
    /** Only when sending again a car the office sent back: the version being answered. */
    version: z.number().int().min(1).optional(),
    registration: z.string().trim().min(5).max(20),
    model_id: uuid,
    mfg_year: z.number().int().min(1980).max(2100),
    km: z.number().int().min(0).max(2_000_000),
    fuel: z.enum(INTAKE_FUELS),
    transmission: z.enum(INTAKE_TRANSMISSIONS),
    city_slug: z.string().trim().min(2).max(60),
    /** One answer for each question of the form. */
    condition: z.record(z.string(), z.enum(INTAKE_CONDITIONS)),
    notes: z.string().trim().max(1000).nullish(),
    price_idea_paise: z.number().int().min(1).max(100_00_00_000_00).nullish(),
    location: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).strict().nullish(),
    photos: z
      .array(z.object({ shot_code: z.string().max(40), media_id: uuid, captured_at: z.string().datetime({ offset: true }) }).strict())
      .min(1)
      .max(20),
  })
  .strict();
export type IntakeCarBody = z.infer<typeof intakeCarBody>;

export const intakeListQuery = z.object({ status: z.enum(['submitted', 'sent_back', 'approved', 'rejected']).optional() });
export const intakeApproveBody = z
  .object({
    version: z.number().int().min(1),
    hub_id: uuid,
    /** What Trust Drive pays for the car; recorded as the cost of the stock. */
    purchase_price_paise: z.number().int().min(1).max(100_00_00_000_00),
    /** The condition notes dealers will read. Left out: the inspector's own notes. */
    dealer_notes: z.string().trim().max(1000).nullish(),
  })
  .strict();
export const intakeNoteBody = z.object({ version: z.number().int().min(1), note: z.string().trim().min(3).max(500) }).strict();

/** Everything the add-car form needs, so it can be filled in without a network. */
export interface IntakeFormView {
  cities: { slug: string; name: string }[];
  makes: { name: string; models: { id: string; name: string }[] }[];
  fuels: readonly string[];
  transmissions: readonly string[];
  questions: { code: string; label: string }[];
  shots: { code: string; label: string; required: boolean }[];
}

export interface IntakeCarView {
  id: string;
  status: 'submitted' | 'sent_back' | 'approved' | 'rejected';
  registration: string;
  title: string;
  model_id: string;
  mfg_year: number;
  km: number;
  fuel: string;
  transmission: string;
  city: string;
  city_slug: string;
  condition: Record<string, 'ok' | 'minor' | 'major'>;
  notes: string | null;
  price_idea_paise: number | null;
  office_note: string | null;
  photos: { shot_code: string; label: string; media_id: string }[];
  submitted_at: string;
  decided_at: string | null;
  version: number;
}
export interface IntakeCarOpsView extends IntakeCarView {
  inspector_name: string | null;
  location: { lat: number; lng: number } | null;
  questions: { code: string; label: string }[];
  purchase_price_paise: number | null;
  inventory_unit_id: string | null;
  vehicle_id: string | null;
}
