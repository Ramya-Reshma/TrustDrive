/**
 * Kysely table types. Hand-written to mirror db/migrations/*.sql: keep them in sync when a
 * migration changes a table. Money columns are bigint in Postgres; the pg driver is configured
 * (db/database.ts) to parse int8 into JS numbers, safe for paise amounts below 2^53.
 */
import type { ColumnType, Generated, Insertable, Selectable } from 'kysely';

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type TimestampNullable = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
type Json = ColumnType<unknown, string | undefined, string>;

export interface AuditLogTable {
  id: Generated<string>;
  occurred_at: Generated<Date>;
  actor_user_id: string | null;
  actor_type: 'user' | 'system' | 'webhook';
  action: string;
  entity_type: string;
  entity_id: string | null;
  before: Json | null;
  after: Json | null;
  ip: string | null;
  user_agent: string | null;
  request_id: string | null;
}

export interface StatusTransitionsTable {
  id: Generated<string>;
  entity_type: string;
  entity_id: string;
  from_status: string | null;
  to_status: string;
  event: string;
  actor_user_id: string | null;
  reason: string | null;
  metadata: Json | null;
  occurred_at: Generated<Date>;
}

export interface OutboxEventsTable {
  id: Generated<string>;
  aggregate_type: string;
  aggregate_id: string;
  event_type: string;
  payload: Json;
  occurred_at: Generated<Date>;
  dispatched_at: TimestampNullable;
  attempts: Generated<number>;
  next_attempt_at: Generated<Date>;
  last_error: string | null;
}

export interface IdempotencyKeysTable {
  id: Generated<string>;
  scope: string;
  key: string;
  request_hash: string;
  state: Generated<'in_progress' | 'completed'>;
  response_status: number | null;
  response_body: Json | null;
  created_at: Generated<Date>;
  expires_at: Generated<Date>;
}

export interface UsersTable {
  id: Generated<string>;
  phone_e164: string;
  phone_verified_at: TimestampNullable;
  name: string | null;
  email: string | null;
  status: Generated<'active' | 'suspended' | 'deleted'>;
  locale: 'en' | 'ta' | null;
  created_at: Generated<Date>;
  last_login_at: TimestampNullable;
  version: Generated<number>;
}

export interface OtpChallengesTable {
  id: Generated<string>;
  phone_e164: string;
  purpose: 'login' | 'confirm_action';
  user_id: string | null;
  action: string | null;
  code_hash: string;
  attempts: Generated<number>;
  max_attempts: Generated<number>;
  ip: string | null;
  created_at: Generated<Date>;
  expires_at: Timestamp;
  consumed_at: TimestampNullable;
}

export interface SessionsTable {
  id: Generated<string>;
  user_id: string;
  token_hash: string;
  client: 'web' | 'mobile';
  app: 'trustdrive' | 'partners' | 'inspector' | 'admin';
  device_id: string | null;
  ip: string | null;
  user_agent: string | null;
  created_at: Generated<Date>;
  last_seen_at: Generated<Date>;
  expires_at: Timestamp;
  idle_timeout_s: number | null;
  mfa_verified_at: TimestampNullable;
  step_up_at: TimestampNullable;
  revoked_at: TimestampNullable;
}

export interface UserMfaTable {
  user_id: string;
  secret_enc: string;
  enrolled_at: TimestampNullable;
  last_used_step: Generated<number>;
  created_at: Generated<Date>;
}

export interface RolesTable {
  id: Generated<string>;
  code: string;
}

export interface RoleAssignmentsTable {
  id: Generated<string>;
  user_id: string;
  role_id: string;
  scope_type: Generated<'global' | 'city' | 'hub' | 'organisation'>;
  scope_id: string | null;
  granted_by: string | null;
  granted_at: Generated<Date>;
  revoked_by: string | null;
  revoked_at: TimestampNullable;
}

export interface PartiesTable {
  id: Generated<string>;
  type: 'person' | 'organisation';
  display_name: string | null;
  user_id: string | null;
  organisation_id: Generated<string | null>;
  kyc_status: Generated<'none' | 'pending' | 'verified' | 'rejected'>;
  created_at: Generated<Date>;
}

export interface StaffProfilesTable {
  user_id: string;
  employee_code: string;
  hub_id: string | null;
  skills: Generated<string[]>;
  max_jobs_per_day: number | null;
  active: Generated<boolean>;
  created_at: Generated<Date>;
}

export interface StaffDevicesTable {
  id: Generated<string>;
  user_id: string;
  device_fingerprint: string;
  platform: 'android' | 'ios';
  model: string | null;
  app_version: string | null;
  push_token: string | null;
  status: Generated<'pending' | 'approved' | 'revoked'>;
  approved_by: string | null;
  approved_at: TimestampNullable;
  revoked_at: TimestampNullable;
  created_at: Generated<Date>;
  version: Generated<number>;
}

export interface MediaObjectsTable {
  id: string;
  bucket: 'private' | 'public';
  object_key: string;
  mime: string;
  bytes: number;
  sha256: string;
  sensitivity: 'public' | 'internal' | 'restricted';
  owner_context_type: string;
  owner_context_id: string | null;
  uploaded_by: string;
  status: Generated<'pending' | 'uploaded' | 'processed' | 'quarantined' | 'deleted'>;
  created_at: Generated<Date>;
  uploaded_at: TimestampNullable;
  phash: string | null;
  phash_status: 'done' | 'not_an_image' | null;
  version: Generated<number>;
}

export interface MediaAccessLogTable {
  id: Generated<string>;
  media_id: string;
  user_id: string;
  purpose: string | null;
  accessed_at: Generated<Date>;
}

/** Phones that get alerts; each belongs to one sign-in. */
export interface UserDevicesTable {
  id: Generated<string>;
  user_id: string;
  session_id: string;
  app: 'partners';
  platform: 'android' | 'ios';
  push_token: string;
  created_at: Generated<Date>;
  last_seen_at: Generated<Date>;
}
export interface NotificationsTable {
  id: Generated<string>;
  dedupe_key: string | null;
  template_code: string;
  channel: 'sms' | 'whatsapp' | 'push' | 'email' | 'in_app';
  recipient_user_id: string | null;
  to_address: string;
  payload: Json;
  status: Generated<'queued' | 'sent' | 'delivered' | 'failed'>;
  provider_message_id: string | null;
  attempts: Generated<number>;
  last_error: string | null;
  created_at: Generated<Date>;
  sent_at: TimestampNullable;
  category: string | null;
  title: string | null;
  body: string | null;
  link: string | null;
  read_at: TimestampNullable;
}

export interface OpsTasksTable {
  id: Generated<string>;
  type: string;
  entity_type: string;
  entity_id: string;
  title: string;
  city_id: string | null;
  assignee_id: string | null;
  due_at: TimestampNullable;
  status: Generated<'open' | 'done' | 'cancelled'>;
  priority: Generated<number>;
  created_at: Generated<Date>;
  completed_at: TimestampNullable;
  completed_by: string | null;
  version: Generated<number>;
}

export interface CitiesTable {
  id: Generated<string>;
  name: string;
  slug: string;
  state: string;
  active: Generated<boolean>;
}

export interface HubsTable {
  id: Generated<string>;
  city_id: string;
  name: string;
  address: string | null;
  capacity: number | null;
  active: Generated<boolean>;
}

export interface MakesTable {
  id: Generated<string>;
  name: string;
  slug: string;
}

export interface ModelsTable {
  category_code: Generated<string>;
  id: Generated<string>;
  make_id: string;
  name: string;
  slug: string;
  body_type: string | null;
  launch_year: number | null;
  discontinued_year: number | null;
  fuels: Generated<string[]>;
  is_popular: Generated<boolean>;
}

export interface VariantsTable {
  id: Generated<string>;
  model_id: string;
  name: string;
  slug: string;
  fuel: string | null;
  transmission: string | null;
  engine_cc: number | null;
  launch_year: number | null;
  discontinued_year: number | null;
  position: Generated<number>;
}

export interface VehiclesTable {
  specs: Generated<unknown>;
  specs_version: Generated<number>;
  category_code: Generated<string>;
  id: Generated<string>;
  vin_normalized: string | null;
  registration_normalized: string | null;
  engine_number: string | null;
  make_id: string | null;
  model_id: string | null;
  variant_id: string | null;
  mfg_year: number | null;
  fuel: string | null;
  transmission: string | null;
  color: string | null;
  identity_status: Generated<'unverified' | 'verified' | 'mismatch'>;
  /** Permanent internal TrustDrive id (TD-000001); set by the database, never changed, never public. */
  td_number: Generated<string>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  version: Generated<number>;
}

export interface VehicleDetailsTable {
  vehicle_id: string;
  variant_name: string | null;
  mfg_month: number | null;
  registered_on: Date | null;
  owner_number: number | null;
  emission_norm: string | null;
  gearbox_type: string | null;
  insurance_type: 'comprehensive' | 'third_party' | 'zero_dep' | 'expired' | null;
  insurance_valid_to: Date | null;
  mileage_kmpl: string | null;
  engine_cc: number | null;
  power_bhp: string | null;
  torque_nm: string | null;
  seats: number | null;
  boot_litres: number | null;
  fuel_tank_litres: number | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface VehicleFeaturesTable {
  vehicle_id: string;
  category: 'safety' | 'comfort' | 'entertainment' | 'exterior';
  name: string;
  is_top: Generated<boolean>;
  position: Generated<number>;
}

export interface OdometerReadingsTable {
  unit: Generated<'km' | 'hours'>;
  id: Generated<string>;
  vehicle_id: string;
  km: number;
  source: 'inspection' | 'seller' | 'document' | 'service';
  source_id: string | null;
  recorded_at: Generated<Date>;
  anomaly: Generated<boolean>;
}

export interface AcquisitionCasesTable {
  id: Generated<string>;
  case_number: string;
  vehicle_id: string;
  seller_party_id: string;
  source: Generated<'web' | 'call' | 'walk_in' | 'trade_in'>;
  city_id: string;
  assigned_to: string | null;
  status: Generated<string>;
  expected_price_paise: number | null;
  km_at_submission: number | null;
  flags: Generated<string[]>;
  route_attempts: Generated<number>;
  closed_reason: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  closed_at: TimestampNullable;
  version: Generated<number>;
}

export interface CaseSubmissionsTable {
  id: Generated<string>;
  case_id: string;
  submitted_by_user_id: string;
  submitter_party_id: string;
  channel: Generated<string>;
  payload: Json;
  media_ids: Generated<string[]>;
  submitted_at: Generated<Date>;
}

// ---------------------------------------------------------------- inspection (0007)
export interface ChecklistTemplatesTable {
  id: Generated<string>;
  code: string;
  version: number;
  status: Generated<'draft' | 'published' | 'retired'>;
  tyre_readings_required: Generated<boolean>;
  category_code: Generated<string>;
  created_at: Generated<Date>;
}
export interface ChecklistSectionsTable {
  id: Generated<string>;
  template_id: string;
  code: string;
  label: string;
  weight: ColumnType<number, number | undefined, number>;
  position: number;
}
export interface ChecklistItemsTable {
  id: Generated<string>;
  template_id: string;
  section_id: string;
  code: string;
  label: string;
  input_type: 'condition' | 'flag' | 'number' | 'text';
  required: Generated<boolean>;
  weight: ColumnType<number, number | undefined, number>;
  red_flag: Generated<boolean>;
  requires_photo_on: Generated<string[]>;
  position: number;
}
export interface ShotRequirementsTable {
  id: Generated<string>;
  template_id: string;
  code: string;
  label: string;
  required: Generated<boolean>;
  position: number;
}
export interface InspectionJobsTable {
  id: Generated<string>;
  job_number: string;
  purpose: 'evaluation' | 'certification' | 'pickup_check' | 'reinspection' | 'intake';
  vehicle_id: string;
  case_id: string | null;
  inventory_unit_id: Generated<string | null>;
  city_id: string;
  template_code: Generated<string>;
  address: string;
  scheduled_start: Timestamp;
  scheduled_end: Timestamp;
  assignee_id: string | null;
  status: Generated<string>;
  lock_device_id: string | null;
  lock_expires_at: TimestampNullable;
  cancel_reason: string | null;
  /** The admin's notes for the inspector (verified listings). */
  instructions: Generated<string | null>;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  version: Generated<number>;
}
export interface InspectionsTable {
  id: string;
  job_id: string;
  template_id: string;
  inspector_id: string;
  /** Null for inspections recorded in the web portal. */
  device_id: string | null;
  channel: Generated<'app' | 'web'>;
  public_remarks: string | null;
  status: Generated<string>;
  started_at: Timestamp;
  received_at: Generated<Date>;
  device_submitted_at: TimestampNullable;
  submitted_at: TimestampNullable;
  checkin_at: TimestampNullable;
  checkin_lat: number | null;
  checkin_lng: number | null;
  checkin_accuracy_m: number | null;
  registration_seen: string | null;
  vin_entered: string | null;
  odometer_km: number | null;
  test_drive_skipped_reason: string | null;
  notes: string | null;
  flags: Generated<string[]>;
  qc_lease_user_id: string | null;
  qc_lease_expires_at: TimestampNullable;
  integrity_checked_at: TimestampNullable;
  version: Generated<number>;
}
export interface IntegrityFlagsTable {
  id: Generated<string>;
  inspection_id: string;
  code: string;
  subject: Generated<string>;
  severity: 'critical' | 'warning' | 'info';
  message: string;
  detail: Json;
  status: Generated<'open' | 'cleared' | 'resolved'>;
  cleared_by: string | null;
  cleared_reason: string | null;
  cleared_at: TimestampNullable;
  first_seen_at: Generated<Date>;
  last_seen_at: Generated<Date>;
}
export interface InspectionAnswersTable {
  id: string;
  inspection_id: string;
  item_id: string;
  severity: 'ok' | 'minor' | 'major' | 'na' | null;
  value: Json | null;
  note: string | null;
  device_updated_at: Timestamp;
  updated_at: Generated<Date>;
}
export interface DamageMarksTable {
  id: string;
  inspection_id: string;
  panel_code: string;
  x: number | null;
  y: number | null;
  damage_type: string;
  severity: number;
  repair_estimate_paise: number | null;
  note: string | null;
  deleted: Generated<boolean>;
  device_updated_at: Timestamp;
}
export interface TyreReadingsTable {
  inspection_id: string;
  position: 'fl' | 'fr' | 'rl' | 'rr' | 'spare';
  tread_mm: ColumnType<number, number, number>;
  brand: string | null;
  dot_week_year: string | null;
  condition: string | null;
}
export interface ObdCodesTable {
  id: string;
  inspection_id: string;
  code: string;
  description: string | null;
  status: Generated<'stored' | 'pending' | 'permanent'>;
}
/** media.photo_masks (migration 0035): one row per original photo and masking version. */
export interface PhotoMasksTable {
  id: Generated<string>;
  original_media_id: string;
  version: number;
  status: Generated<'pending' | 'processing' | 'processed' | 'manual_review' | 'failed' | 'public_approved' | 'superseded'>;
  source: 'model' | 'manual';
  masked_media_id: string | null;
  model_version: string | null;
  outcome: 'masked' | 'masked_review' | 'review' | 'failed' | null;
  review_reasons: Generated<string[]>;
  detection: unknown | null;
  regions: unknown | null;
  attempts: Generated<number>;
  last_error_code: string | null;
  next_attempt_at: Date | null;
  decided_by: string | null;
  decided_at: Date | null;
  decision_note: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  row_version: Generated<number>;
}
export interface InspectionMediaTable {
  id: Generated<string>;
  inspection_id: string;
  media_id: string;
  shot_code: string | null;
  item_code: string | null;
  damage_mark_id: string | null;
  captured_at: Timestamp;
  lat: number | null;
  lng: number | null;
  created_at: Generated<Date>;
}
export interface QcReviewsTable {
  id: Generated<string>;
  inspection_id: string;
  reviewer_id: string;
  outcome: 'approved' | 'reshoot' | 'rejected';
  notes: string | null;
  created_at: Generated<Date>;
}
export interface QcFindingsTable {
  id: Generated<string>;
  qc_review_id: string;
  inspection_id: string;
  target_type: 'shot' | 'item' | 'damage';
  target_ref: string;
  finding: 'reshoot' | 'adjust';
  reason_code: string;
  original_value: Json | null;
  adjusted_value: Json | null;
  resolved_at: TimestampNullable;
}
export interface InspectionReportsTable {
  id: Generated<string>;
  vehicle_id: string;
  inspection_id: string;
  job_id: string;
  case_id: string | null;
  version: number;
  overall_score: ColumnType<number, number, number>;
  section_scores: Json;
  red_flags: Generated<string[]>;
  retail_eligible: boolean;
  public_payload: Json;
  internal_payload: Json;
  generated_at: Generated<Date>;
  superseded_by: string | null;
}
export interface InspectionQuarantineTable {
  id: Generated<string>;
  job_id: string | null;
  inspection_id: string | null;
  user_id: string;
  device_id: string | null;
  mutation: Json;
  reason: string;
  created_at: Generated<Date>;
  resolved_by: string | null;
  resolution: string | null;
  resolved_at: TimestampNullable;
}

// ---------------------------------------------------------------- phase 3 (0008)
export interface VehicleDocumentsTable {
  id: Generated<string>;
  vehicle_id: string;
  type: 'rc' | 'insurance' | 'puc' | 'noc' | 'form29' | 'form30' | 'service_record' | 'invoice' | 'other';
  media_id: string;
  doc_version: Generated<number>;
  valid_from: TimestampNullable;
  valid_to: TimestampNullable;
  verification_status: Generated<'pending' | 'verified' | 'rejected'>;
  verified_by: string | null;
  verified_at: TimestampNullable;
  created_at: Generated<Date>;
}
export interface RtoTransfersTable {
  id: Generated<string>;
  transfer_number: string;
  vehicle_id: string;
  ownership_id: string;
  from_party_id: string;
  to_party_id: string;
  source_type: string;
  source_id: string;
  responsible: 'trust_drive' | 'dealer' | 'buyer';
  hypothecated: Generated<boolean>;
  status: Generated<'documents_pending' | 'submitted' | 'approved' | 'rejected' | 'cancelled'>;
  rto_office: string | null;
  application_number: string | null;
  fees_paise: number | null;
  submitted_at: TimestampNullable;
  submitted_by: string | null;
  new_rc_number: string | null;
  rc_issued_on: ColumnType<Date | string | null, string | null | undefined, string | null>;
  rc_media_id: string | null;
  approved_at: TimestampNullable;
  approved_by: string | null;
  rejection_reason: string | null;
  cancel_reason: string | null;
  due_at: Timestamp;
  last_reminder_at: TimestampNullable;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  version: Generated<number>;
}
export interface RtoTransferDocumentsTable {
  id: Generated<string>;
  transfer_id: string;
  doc_type: string;
  media_id: string;
  status: Generated<'uploaded' | 'verified' | 'rejected'>;
  note: string | null;
  uploaded_by: string;
  verified_by: string | null;
  verified_at: TimestampNullable;
  created_at: Generated<Date>;
}
export interface RegistrationLookupsTable {
  id: Generated<string>;
  vehicle_id: string;
  registration: string;
  provider: string;
  trigger: 'seller_intake' | 'staff';
  requested_by: string | null;
  found: boolean;
  record: Json;
  flags: Json;
  blocking: Generated<boolean>;
  accepted_by: string | null;
  accepted_reason: string | null;
  accepted_at: TimestampNullable;
  created_at: Generated<Date>;
}
export interface AddonProductsTable {
  id: Generated<string>;
  code: string;
  kind: string;
  name: string;
  description: string;
  price_paise: number;
  cost_paise: Generated<number>;
  provider_name: string;
  term_months: number;
  max_vehicle_age_years: number | null;
  max_km: number | null;
  active: Generated<boolean>;
  updated_by: string | null;
  updated_at: Generated<Date>;
  version: Generated<number>;
}
export interface SaleOrderItemsTable {
  id: Generated<string>;
  sale_order_id: string;
  addon_id: string;
  kind: string;
  name: string;
  price_paise: number;
  cost_paise: Generated<number>;
  provider_name: string;
  term_months: number;
  status: Generated<'active' | 'removed'>;
  certificate_number: string | null;
  starts_on: ColumnType<Date | string | null, string | null | undefined, string | null>;
  ends_on: ColumnType<Date | string | null, string | null | undefined, string | null>;
  added_by: string;
  removed_by: string | null;
  created_at: Generated<Date>;
  removed_at: TimestampNullable;
}
export interface SavedSearchesTable {
  id: Generated<string>;
  user_id: string;
  name: string;
  filters: Json;
  alert: Generated<boolean>;
  created_at: Generated<Date>;
  deleted_at: TimestampNullable;
}
export interface SystemSettingsTable {
  key: string;
  version: number;
  value: Json;
  changed_by: string | null;
  changed_at: Generated<Date>;
}
export interface VehicleOwnershipsTable {
  id: Generated<string>;
  vehicle_id: string;
  owner_party_id: string;
  owner_serial: number | null;
  period: string; // tstzrange literal
  source: 'manual' | 'registration_lookup' | 'purchase_order' | 'sale_order' | 'auction_result';
  source_id: string | null;
  rto_transfer_status: Generated<'not_required' | 'pending' | 'done'>;
  created_at: Generated<Date>;
}
export interface ValuationsTable {
  id: Generated<string>;
  case_id: string;
  vehicle_id: string;
  inspection_report_id: string | null;
  model_version: string;
  source: 'model' | 'manual';
  inputs: Json;
  retail_estimate_paise: number;
  refurb_estimate_paise: number;
  holding_cost_paise: number;
  target_margin_bps: number;
  max_purchase_paise: number;
  notes: string | null;
  created_by: string;
  created_at: Generated<Date>;
}
export interface RoutingRuleSetsTable {
  category_code: Generated<string>;
  id: Generated<string>;
  version: number;
  rules: Json;
  active: Generated<boolean>;
  created_at: Generated<Date>;
}
export interface RoutingEvaluationsTable {
  id: Generated<string>;
  case_id: string;
  valuation_id: string;
  rule_set_id: string;
  results: Json;
  recommended_route: string | null;
  created_at: Generated<Date>;
}
export interface RouteDecisionsTable {
  id: Generated<string>;
  case_id: string;
  route: 'direct_purchase' | 'dealer_auction' | 'owner_listing' | 'trade_listing';
  routing_evaluation_id: string;
  overridden: Generated<boolean>;
  reason: string | null;
  decided_by: string;
  decided_at: Generated<Date>;
  status: Generated<'active' | 'succeeded' | 'failed' | 'withdrawn'>;
  ended_reason: string | null;
  ended_at: TimestampNullable;
}
export interface PurchaseOffersTable {
  id: Generated<string>;
  offer_number: string;
  case_id: string;
  route_decision_id: string;
  valuation_id: string;
  amount_paise: number;
  valid_until: Timestamp;
  terms_version: Generated<string>;
  conditions: Json;
  status: Generated<string>;
  supersedes_offer_id: string | null;
  seller_counter_paise: number | null;
  created_by: string;
  approved_by: string | null;
  approved_at: TimestampNullable;
  sent_at: TimestampNullable;
  responded_at: TimestampNullable;
  response_meta: Json | null;
  created_at: Generated<Date>;
  version: Generated<number>;
}
export interface PurchaseOrdersTable {
  id: Generated<string>;
  po_number: string;
  case_id: string;
  offer_id: string;
  vehicle_id: string;
  seller_party_id: string;
  agreed_price_paise: number;
  loan_payoff_paise: Generated<number>;
  lender_name: string | null;
  status: Generated<string>;
  handover_km: number | null;
  hub_id: string | null;
  completed_at: TimestampNullable;
  created_at: Generated<Date>;
  version: Generated<number>;
}
export interface PoDocumentChecklistTable {
  po_id: string;
  doc_type: 'rc' | 'insurance' | 'seller_id' | 'form29' | 'form30' | 'noc';
  required: Generated<boolean>;
  vehicle_document_id: string | null;
  status: Generated<'missing' | 'uploaded' | 'verified' | 'rejected'>;
  verified_by: string | null;
  verified_at: TimestampNullable;
  note: string | null;
}
export interface InventoryUnitsTable {
  id: Generated<string>;
  unit_number: string;
  vehicle_id: string;
  purchase_order_id: string | null;
  hub_id: string;
  status: Generated<string>;
  acquired_at: Generated<Date>;
  ready_at: TimestampNullable;
  created_at: Generated<Date>;
  version: Generated<number>;
}
export interface IntakeCarsTable {
  id: string;
  inspector_id: string;
  device_id: string;
  status: Generated<'submitted' | 'sent_back' | 'approved' | 'rejected'>;
  registration_normalized: string;
  model_id: string;
  mfg_year: number;
  km: number;
  fuel: string;
  transmission: string;
  city_id: string;
  condition: unknown;
  notes: string | null;
  price_idea_paise: number | null;
  lat: number | null;
  lng: number | null;
  office_note: string | null;
  decided_by: string | null;
  decided_at: TimestampNullable;
  purchase_price_paise: number | null;
  vehicle_id: string | null;
  inventory_unit_id: string | null;
  submitted_at: Generated<Date>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  version: Generated<number>;
}
export interface LedgerAccountsTable {
  code: string;
  name: string;
  type: 'asset' | 'liability' | 'equity' | 'income' | 'expense';
  normal_side: 'debit' | 'credit';
  active: Generated<boolean>;
}
export interface JournalEntriesTable {
  id: Generated<string>;
  entry_number: string;
  fiscal_date: Generated<Date>;
  entry_type: string;
  source_type: string;
  source_id: string;
  description: string;
  reverses_entry_id: string | null;
  posted_by: string | null;
  posted_at: Generated<Date>;
  idempotency_key: string;
}
export interface JournalLinesTable {
  id: Generated<string>;
  entry_id: string;
  account_code: string;
  debit_paise: Generated<number>;
  credit_paise: Generated<number>;
  vehicle_id: string | null;
  case_id: string | null;
  route: string | null;
  party_id: string | null;
  inventory_unit_id: string | null;
  memo: string | null;
}
export interface ExpensesTable {
  id: Generated<string>;
  expense_number: string;
  category: 'inspection' | 'refurb' | 'logistics' | 'rto' | 'marketing' | 'other';
  vehicle_id: string | null;
  inventory_unit_id: string | null;
  vendor_name: string;
  description: string;
  amount_paise: number;
  invoice_media_id: string | null;
  status: Generated<'submitted' | 'approved' | 'rejected'>;
  created_by: string;
  approved_by: string | null;
  approved_at: TimestampNullable;
  rejected_reason: string | null;
  journal_entry_id: string | null;
  created_at: Generated<Date>;
  version: Generated<number>;
}
export interface PayoutsTable {
  id: Generated<string>;
  payout_number: string;
  purpose: 'seller_payment' | 'loan_payoff' | 'vendor' | 'deposit_refund';
  purchase_order_id: string | null;
  expense_id: string | null;
  payee_party_id: string | null;
  payee_name: string;
  amount_paise: number;
  status: Generated<'pending_approval' | 'approved' | 'processing' | 'paid' | 'failed' | 'reversed' | 'cancelled'>;
  method: Generated<string>;
  utr: string | null;
  created_by: string | null;
  approved_by: string | null;
  approved_at: TimestampNullable;
  paid_by: string | null;
  paid_at: TimestampNullable;
  journal_entry_id: string | null;
  created_at: Generated<Date>;
  version: Generated<number>;
  bank_account_id: string | null;
  provider: string | null;
  provider_payout_id: string | null;
  attempts: Generated<number>;
  failure_reason: string | null;
  sent_by: string | null;
  sent_at: TimestampNullable;
  reversed_at: TimestampNullable;
  fees_paise: number | null;
  deposit_refund_id: string | null;
}
export interface BankAccountsTable {
  id: Generated<string>;
  party_id: string | null;
  holder_name: string;
  ifsc: string;
  account_enc: string;
  account_last4: string;
  fingerprint: string;
  status: Generated<'pending' | 'verified' | 'name_mismatch' | 'failed' | 'disabled'>;
  registered_name: string | null;
  name_score: number | null;
  failure_reason: string | null;
  verified_at: TimestampNullable;
  provider_contact_id: string | null;
  provider_fund_account_id: string | null;
  provider_validation_id: string | null;
  added_via: 'self' | 'staff';
  added_by: string;
  override_by: string | null;
  override_reason: string | null;
  created_at: Generated<Date>;
  disabled_at: TimestampNullable;
  version: Generated<number>;
}
export interface PayoutAttemptsTable {
  id: Generated<string>;
  payout_id: string;
  attempt: number;
  idempotency_key: string;
  provider: string;
  provider_payout_id: string | null;
  status: string;
  detail: Json;
  created_by: string | null;
  created_at: Generated<Date>;
}

// ---------------------------------------------------------------- phase 4 (0009)
export interface VehicleChannelLocksTable {
  id: Generated<string>;
  vehicle_id: string;
  holder_type: 'listing' | 'auction';
  holder_id: string;
  acquired_at: Generated<Date>;
  released_at: TimestampNullable;
}
export interface ListingsTable {
  category_code: Generated<string>;
  id: Generated<string>;
  listing_number: string;
  vehicle_id: string;
  channel: Generated<'retail' | 'owner' | 'trade' | 'verified'>;
  inventory_unit_id: string | null;
  inspection_report_id: string;
  city_id: string;
  hub_id: string | null;
  slug: string;
  title: string;
  highlights: Generated<string[]>;
  status: Generated<string>;
  plates_checked_by: string | null;
  audience: Generated<'public' | 'dealers'>;
  seller_party_id: string | null;
  case_id: string | null;
  expires_at: TimestampNullable;
  published_at: TimestampNullable;
  ended_at: TimestampNullable;
  end_reason: string | null;
  created_by: string;
  created_at: Generated<Date>;
  version: Generated<number>;
}
export interface ListingPricesTable {
  id: Generated<string>;
  listing_id: string;
  price_paise: number;
  effective_from: Generated<Date>;
  set_by: string;
  reason: string | null;
}
/** Phase 7 (0027): branded PDF reports of verified listings, one row per version. */
export interface ListingReportPdfsTable {
  id: Generated<string>;
  listing_id: string;
  version: number;
  reference: string;
  object_key: string;
  bytes: number;
  sha256: string;
  content_hash: string;
  reason: 'published' | 'price_changed' | 'manual';
  generated_by: string | null;
  generated_at: Generated<Date>;
}
export interface ListingMediaTable {
  listing_id: string;
  source_media_id: string;
  public_key: string;
  label: string | null;
  position: number;
  /** Set when the published file is an approved masked copy (plate masking); plate-showing shots need it. */
  mask_id: Generated<string | null>;
}
export interface WishlistsTable {
  user_id: string;
  listing_id: string;
  created_at: Generated<Date>;
  price_alert: Generated<boolean>;
}
export interface EnquiriesTable {
  id: Generated<string>;
  listing_id: string;
  user_id: string;
  message: string;
  status: Generated<'open' | 'closed'>;
  created_at: Generated<Date>;
}
export interface TestDrivesTable {
  id: Generated<string>;
  listing_id: string;
  vehicle_id: string;
  customer_user_id: string;
  type: Generated<'hub' | 'home'>;
  hub_id: string | null;
  slot: string; // tstzrange
  status: Generated<string>;
  cancel_reason: string | null;
  created_at: Generated<Date>;
  version: Generated<number>;
}
export interface ReservationsTable {
  id: Generated<string>;
  reservation_number: string;
  listing_id: string;
  vehicle_id: string;
  customer_user_id: string;
  price_snapshot_paise: number;
  listing_price_id: string;
  deposit_paise: number;
  hold_expires_at: Timestamp;
  status: Generated<string>;
  cancel_reason: string | null;
  created_at: Generated<Date>;
  version: Generated<number>;
}
export interface SaleOrdersTable {
  id: Generated<string>;
  so_number: string;
  listing_id: string;
  reservation_id: string | null;
  vehicle_id: string;
  inventory_unit_id: string;
  buyer_user_id: string;
  buyer_party_id: string;
  agreed_price_paise: number;
  status: Generated<string>;
  delivered_at: TimestampNullable;
  delivery_km: number | null;
  created_by: string;
  created_at: Generated<Date>;
  version: Generated<number>;
  addons_paise: Generated<number>;
}
export interface PaymentsTable {
  id: Generated<string>;
  payment_number: string;
  purpose: 'reservation_deposit' | 'sale_payment';
  reservation_id: string | null;
  sale_order_id: string | null;
  payer_user_id: string;
  amount_paise: number;
  provider: 'razorpay' | 'simulated' | 'bank_transfer';
  provider_order_id: string | null;
  provider_payment_id: string | null;
  status: Generated<'created' | 'captured' | 'failed' | 'refunded'>;
  captured_at: TimestampNullable;
  recorded_by: string | null;
  journal_entry_id: string | null;
  created_at: Generated<Date>;
  version: Generated<number>;
}
export interface RefundsTable {
  id: Generated<string>;
  refund_number: string;
  payment_id: string;
  amount_paise: number;
  reason: string;
  provider_refund_id: string | null;
  status: Generated<'requested' | 'processed' | 'failed'>;
  attempts: Generated<number>;
  last_error: string | null;
  requested_by: string | null;
  journal_entry_id: string | null;
  created_at: Generated<Date>;
  processed_at: TimestampNullable;
  version: Generated<number>;
}
export interface WebhookEventsTable {
  id: Generated<string>;
  provider: string;
  provider_event_id: string;
  event_type: string;
  payload: Json;
  signature_valid: boolean;
  received_at: Generated<Date>;
  processed_at: TimestampNullable;
  error: string | null;
}

// ---------------------------------------------------------------- phase 5 (0010)
export interface OrganisationsTable {
  id: Generated<string>;
  legal_name: string;
  trade_name: string | null;
  gstin: string | null;
  pan_last4: string | null;
  city_id: string;
  address: string;
  created_at: Generated<Date>;
}
export interface OrganisationMembersTable {
  organisation_id: string;
  user_id: string;
  member_role: 'owner' | 'buyer';
  added_at: Generated<Date>;
}
export interface DealerProfilesTable {
  organisation_id: string;
  id: ColumnType<string, never, never>;
  status: Generated<string>;
  deposit_required_paise: number;
  strikes: Generated<number>;
  operating_city_ids: string[];
  applied_by: string;
  decided_by: string | null;
  decided_at: TimestampNullable;
  status_reason: string | null;
  created_at: Generated<Date>;
  version: Generated<number>;
  kam_user_id: string | null;
  buying_limit_multiplier: number | null;
  trial_ends_at: TimestampNullable;
}
export interface DealerOnboardingTable {
  organisation_id: string;
  first_name: string;
  last_name: string;
  business_done_at: TimestampNullable;
  shop_lat: number | null;
  shop_lng: number | null;
  shop_accuracy_m: number | null;
  photos_done_at: TimestampNullable;
  kyc_done_at: TimestampNullable;
  deposit_deferred_at: TimestampNullable;
  documents_done_at: TimestampNullable;
  agreement_version: string | null;
  esign_provider: string | null;
  esign_txn_id: string | null;
  esign_aadhaar_last4: string | null;
  agreement_signed_at: TimestampNullable;
  submitted_at: TimestampNullable;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface DealerEsignRequestsTable {
  id: Generated<string>;
  organisation_id: string;
  provider: string;
  provider_txn_id: string;
  agreement_version: string;
  aadhaar_last4: string | null;
  phone_last4: string | null;
  status: Generated<'otp_sent' | 'signed' | 'failed' | 'expired'>;
  attempts: Generated<number>;
  expires_at: Date;
  created_by: string;
  created_at: Generated<Date>;
  completed_at: TimestampNullable;
}
export interface DealerDocumentsTable {
  organisation_id: string;
  doc_type: string;
  media_id: string;
  status: Generated<'uploaded' | 'verified' | 'rejected'>;
  uploaded_by: string;
  verified_by: string | null;
  verified_at: TimestampNullable;
  note: string | null;
}
export interface CommissionRulesTable {
  category_code: Generated<string>;
  id: Generated<string>;
  code: string;
  version: number;
  route: string;
  payer_side: 'buyer' | 'seller';
  basis: 'slab' | 'percent' | 'flat';
  slabs: Json | null;
  rate_bps: number | null;
  flat_paise: number | null;
  min_paise: number | null;
  max_paise: number | null;
  gst_rate_bps: number;
  active: Generated<boolean>;
  effective_from: Generated<Date>;
}
export interface CommissionPostingsTable {
  id: Generated<string>;
  source_type: 'auction_result' | 'sale_order' | 'trade' | 'trade_purchase' | 'owner_sale';
  source_id: string;
  rule_id: string;
  base_paise: number;
  commission_paise: number;
  gst_paise: Generated<number>;
  payer_party_id: string;
  journal_entry_id: string;
  created_at: Generated<Date>;
}
export interface DealerReceiptsTable {
  id: Generated<string>;
  receipt_number: string;
  organisation_id: string;
  purpose: 'deposit' | 'commission' | 'vehicle_payment';
  amount_paise: number;
  bank_reference: string;
  recorded_by: string;
  journal_entry_id: string;
  created_at: Generated<Date>;
}
export interface AuctionsTable {
  id: Generated<string>;
  auction_number: string;
  format: Generated<'live' | 'sealed'>;
  vehicle_id: string;
  case_id: string | null;
  inventory_unit_id: string | null;
  route_decision_id: string | null;
  inspection_report_id: string;
  city_id: string;
  start_price_paise: number;
  reserve_price_paise: number | null;
  min_increment_paise: number;
  start_at: Timestamp;
  end_at: Timestamp;
  decision_deadline: Timestamp;
  confirm_hours: Generated<number>;
  status: Generated<string>;
  commission_rule_id: string;
  cancel_reason: string | null;
  created_by: string;
  created_at: Generated<Date>;
  version: Generated<number>;
  // v2 (0028)
  run_id: string | null;
  hard_end_at: TimestampNullable;
  extension_count: Generated<number>;
  max_extensions: Generated<number>;
  extension_seconds: Generated<number>;
  attempt_number: Generated<number>;
  previous_auction_id: string | null;
  increment_ladder: ColumnType<unknown, string | null | undefined, string | null>;
  scope: Generated<'city' | 'pan_india'>;
  closed_at: TimestampNullable;
}
export interface AuctionInvitationsTable {
  auction_id: string;
  dealer_org_id: string;
  eligibility_snapshot: Json;
  invited_at: Generated<Date>;
}
export interface BidsTable {
  id: Generated<string>;
  auction_id: string;
  dealer_org_id: string;
  placed_by_user_id: string;
  amount_paise: number;
  placed_at: Generated<Date>;
  status: Generated<'active' | 'outbid' | 'won' | 'lost' | 'void'>;
  idempotency_key: string | null;
  source: Generated<'manual' | 'auto'>;
  proxy_id: string | null;
}
export interface AuctionResultsTable {
  id: Generated<string>;
  auction_id: string;
  winning_bid_id: string;
  dealer_org_id: string;
  amount_paise: number;
  below_reserve: boolean;
  seller_decided_by: string;
  seller_decided_at: Generated<Date>;
  confirm_deadline: Timestamp;
  dealer_confirmed_at: TimestampNullable;
  dealer_confirmed_by: string | null;
  status: Generated<'awarded' | 'completed' | 'defaulted' | 'cancelled'>;
  buyer_premium_paise: number;
  rule_snapshot: Json;
  payment_reference: string | null;
  completed_at: TimestampNullable;
  created_at: Generated<Date>;
  version: Generated<number>;
  via_negotiation: Generated<boolean>;
}

// ---------------------------------------------------------------- auction v2 (0028–0033, ADR 0017)
export interface AuctionRunsTable {
  id: Generated<string>;
  run_number: string;
  name: string;
  city_id: string | null;
  starts_at: Timestamp;
  stagger_seconds: Generated<number>;
  duration_minutes: Generated<number>;
  status: Generated<'draft' | 'scheduled' | 'live' | 'closed' | 'cancelled'>;
  created_by: string;
  created_at: Generated<Date>;
  version: Generated<number>;
}
export interface ProxyBidsTable {
  id: Generated<string>;
  seq: ColumnType<number, never, never>;
  auction_id: string;
  dealer_org_id: string;
  set_by_user_id: string;
  max_paise: number;
  status: Generated<'active' | 'exhausted' | 'cancelled' | 'closed'>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface WatchlistTable {
  dealer_org_id: string;
  auction_id: string;
  added_by: string;
  added_at: Generated<Date>;
  reminded_at: TimestampNullable;
}
export interface DealerAlertsTable {
  id: Generated<string>;
  dealer_org_id: string;
  created_by: string;
  make_id: string | null;
  model_id: string | null;
  year_from: number | null;
  year_to: number | null;
  max_km: number | null;
  fuel: string | null;
  budget_max_paise: number | null;
  city_id: string | null;
  active: Generated<boolean>;
  created_at: Generated<Date>;
}
export interface DealerAlertMatchesTable {
  alert_id: string;
  auction_id: string;
  matched_at: Generated<Date>;
}
export interface NegotiationsTable {
  id: Generated<string>;
  auction_id: string;
  status: Generated<'open' | 'countered' | 'seller_asked' | 'pending_approval' | 'agreed' | 'failed'>;
  top_bid_paise: number;
  reserve_price_paise: number;
  deadline: Timestamp;
  offer_rank: number | null;
  offer_bid_id: string | null;
  offer_dealer_org_id: string | null;
  offer_amount_paise: number | null;
  offer_deadline: TimestampNullable;
  proposed_by: string | null;
  approved_by: string | null;
  approved_at: TimestampNullable;
  created_at: Generated<Date>;
  version: Generated<number>;
}
export interface NegotiationEventsTable {
  id: Generated<string>;
  negotiation_id: string;
  event: string;
  actor_type: 'staff' | 'seller' | 'dealer' | 'system';
  actor_user_id: string | null;
  dealer_org_id: string | null;
  amount_paise: number | null;
  note: string | null;
  occurred_at: Generated<Date>;
}
export interface PostWinTable {
  id: Generated<string>;
  result_id: string;
  auction_id: string;
  dealer_org_id: string;
  status: Generated<string>;
  confirm_deadline: Timestamp;
  pdi_deadline: TimestampNullable;
  payment_deadline: TimestampNullable;
  pdi_at: TimestampNullable;
  pdi_by: string | null;
  pdi_notes: string | null;
  final_price_paise: number;
  buyer_premium_paise: number;
  payment_method: 'direct_to_seller' | 'razorpay' | 'bank_transfer' | null;
  payment_reference: string | null;
  gateway_order_id: string | null;
  paid_at: TimestampNullable;
  paid_recorded_by: string | null;
  delivery_mode: 'hub' | 'doorstep' | null;
  delivery_slot_at: TimestampNullable;
  delivery_address: string | null;
  delivery_person: string | null;
  delivery_phone: string | null;
  handover_checklist: ColumnType<unknown, string | null | undefined, string | null>;
  documents_handed: Generated<string[]>;
  handover_photo_ids: Generated<string[]>;
  handover_km: number | null;
  delivered_at: TimestampNullable;
  delivered_by: string | null;
  completed_at: TimestampNullable;
  created_at: Generated<Date>;
  version: Generated<number>;
  pdi_reminded_at: TimestampNullable;
  original_price_paise: number | null;
  payment_reminded_at: TimestampNullable;
}
export interface MismatchClaimsTable {
  id: Generated<string>;
  post_win_id: string;
  raised_by: string;
  items: Json;
  description: string;
  requested_reduction_paise: number | null;
  status: Generated<'open' | 'rejected' | 'repriced' | 'deal_cancelled'>;
  decided_by: string | null;
  decided_at: TimestampNullable;
  decision_note: string | null;
  new_price_paise: number | null;
  created_at: Generated<Date>;
  version: Generated<number>;
}
export interface MismatchClaimMediaTable {
  claim_id: string;
  media_id: string;
}
export interface DepositTopupsTable {
  id: Generated<string>;
  topup_number: string;
  organisation_id: string;
  amount_paise: number;
  provider: 'razorpay' | 'simulated';
  provider_order_id: string;
  provider_payment_id: string | null;
  status: Generated<'created' | 'captured' | 'failed'>;
  created_by: string;
  journal_entry_id: string | null;
  created_at: Generated<Date>;
  captured_at: TimestampNullable;
  version: Generated<number>;
}
export interface DepositRefundsTable {
  id: Generated<string>;
  refund_number: string;
  organisation_id: string;
  amount_paise: number;
  status: Generated<'requested' | 'approved' | 'paid' | 'rejected'>;
  requested_by: string;
  requested_at: Generated<Date>;
  decided_by: string | null;
  decided_at: TimestampNullable;
  note: string | null;
  payout_id: string | null;
  created_at: Generated<Date>;
  version: Generated<number>;
}
export interface AuctionIntegrityFlagsTable {
  id: Generated<string>;
  kind: 'linked_dealer' | 'bid_pair' | 'win_then_default' | 'bid_then_claim';
  dealer_org_id: string;
  other_dealer_org_id: string | null;
  auction_id: string | null;
  details: Json;
  fingerprint: string;
  status: Generated<'open' | 'dismissed' | 'actioned'>;
  reviewed_by: string | null;
  reviewed_at: TimestampNullable;
  note: string | null;
  created_at: Generated<Date>;
  version: Generated<number>;
}

// ---------------------------------------------------------------- phase 6 (0011)
export interface ListingAgreementsTable {
  id: Generated<string>;
  listing_id: string;
  terms_version: string;
  fee_rule_id: string;
  fee_snapshot: Json;
  accepted_by: string;
  accepted_at: Generated<Date>;
  challenge_id: string;
  ip: string | null;
  user_agent: string | null;
}
export interface TradePurchasesTable {
  id: Generated<string>;
  purchase_number: string;
  listing_id: string;
  dealer_org_id: string;
  placed_by_user_id: string;
  price_paise: number;
  buyer_premium_paise: number;
  rule_snapshot: Json;
  status: Generated<string>;
  payment_reference: string | null;
  cancel_reason: string | null;
  completed_at: TimestampNullable;
  created_at: Generated<Date>;
  version: Generated<number>;
}
export interface OwnerSalesTable {
  id: Generated<string>;
  listing_id: string;
  buyer_party_id: string;
  sale_price_paise: number;
  success_fee_paise: number;
  rule_snapshot: Json;
  transfer_media_id: string | null;
  recorded_by: string;
  created_at: Generated<Date>;
}

// ---------------------------------------------------------------- notifications & invoices (0014)
export interface NotifyPreferencesTable {
  user_id: string;
  whatsapp: Generated<boolean>;
  sms: Generated<boolean>;
  updated_at: Generated<Date>;
}
export interface InvoicesTable {
  id: Generated<string>;
  invoice_number: string;
  kind: 'dealer_fee' | 'seller_fee' | 'vehicle_sale';
  party_id: string;
  source_type: string;
  source_id: string;
  vehicle_id: string | null;
  description: string;
  amount_paise: number;
  paid_paise: Generated<number>;
  status: Generated<'issued' | 'paid' | 'cancelled'>;
  issued_at: Generated<Date>;
  due_at: Timestamp;
  paid_at: TimestampNullable;
  journal_entry_id: string | null;
  last_reminder_at: TimestampNullable;
  version: Generated<number>;
}
export interface CustomerReceiptsTable {
  id: Generated<string>;
  receipt_number: string;
  party_id: string;
  amount_paise: number;
  bank_reference: string;
  recorded_by: string;
  journal_entry_id: string;
  created_at: Generated<Date>;
}
export interface InvoiceAllocationsTable {
  id: Generated<string>;
  invoice_id: string;
  receipt_type: 'dealer_receipt' | 'customer_receipt';
  receipt_id: string;
  amount_paise: number;
  created_at: Generated<Date>;
}

export interface ListingSubmissionsTable {
  id: Generated<string>;
  vehicle_id: string;
  case_id: string;
  seller_user_id: string;
  seller_party_id: string;
  seller_name: string;
  seller_phone_e164: string;
  make_id: string;
  model_id: string;
  mfg_year: number;
  km_driven: number;
  owner_number: number;
  fuel: 'petrol' | 'diesel' | 'cng' | 'electric' | 'hybrid';
  city_id: string;
  expected_price_paise: number;
  final_price_paise: number | null;
  status: Generated<
    | 'pending_admin_review'
    | 'under_admin_review'
    | 'inspector_assigned'
    | 'inspection_in_progress'
    | 'inspection_completed'
    | 'correction_required'
    | 'pending_final_approval'
    | 'approved'
    | 'published'
    | 'rejected'
    | 'sold'
  >;
  correction_note: string | null;
  rejection_reason: string | null;
  inspection_job_id: Generated<string | null>;
  submitted_at: Generated<Date>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  version: Generated<number>;
  /** Phase 5: final approval and the listing it published. */
  inspection_report_id: string | null;
  listing_id: string | null;
  approved_at: TimestampNullable;
  approved_by: string | null;
  public_remarks: string | null;
  highlights: Generated<string[]>;
  public_photo_media_ids: Generated<string[]>;
}
export interface SubmissionPhotosTable {
  id: Generated<string>;
  submission_id: string;
  slot: string;
  media_id: string;
  uploaded_by: string;
  created_at: Generated<Date>;
  replaced_at: TimestampNullable;
}
export interface SubmissionPriceHistoryTable {
  id: Generated<string>;
  submission_id: string;
  field: 'expected' | 'final';
  previous_paise: number | null;
  new_paise: number;
  changed_by: string;
  remark: string | null;
  changed_at: Generated<Date>;
}

export interface Database {
  'acquisition.listing_submissions': ListingSubmissionsTable;
  'acquisition.submission_photos': SubmissionPhotosTable;
  'acquisition.submission_price_history': SubmissionPriceHistoryTable;
  'notify.preferences': NotifyPreferencesTable;
  'finance.invoices': InvoicesTable;
  'finance.customer_receipts': CustomerReceiptsTable;
  'finance.invoice_allocations': InvoiceAllocationsTable;
  'listing.listing_agreements': ListingAgreementsTable;
  'listing.trade_purchases': TradePurchasesTable;
  'listing.owner_sales': OwnerSalesTable;
  'identity.organisations': OrganisationsTable;
  'identity.organisation_members': OrganisationMembersTable;
  'identity.dealer_profiles': DealerProfilesTable;
  'identity.dealer_documents': DealerDocumentsTable;
  'identity.dealer_onboarding': DealerOnboardingTable;
  'identity.dealer_esign_requests': DealerEsignRequestsTable;
  'finance.commission_rules': CommissionRulesTable;
  'finance.commission_postings': CommissionPostingsTable;
  'finance.dealer_receipts': DealerReceiptsTable;
  'auction.auctions': AuctionsTable;
  'auction.auction_invitations': AuctionInvitationsTable;
  'auction.bids': BidsTable;
  'auction.auction_results': AuctionResultsTable;
  'auction.auction_runs': AuctionRunsTable;
  'auction.proxy_bids': ProxyBidsTable;
  'auction.watchlist': WatchlistTable;
  'auction.dealer_alerts': DealerAlertsTable;
  'auction.dealer_alert_matches': DealerAlertMatchesTable;
  'auction.negotiations': NegotiationsTable;
  'auction.negotiation_events': NegotiationEventsTable;
  'auction.post_win': PostWinTable;
  'auction.mismatch_claims': MismatchClaimsTable;
  'auction.mismatch_claim_media': MismatchClaimMediaTable;
  'auction.integrity_flags': AuctionIntegrityFlagsTable;
  'finance.deposit_topups': DepositTopupsTable;
  'finance.deposit_refunds': DepositRefundsTable;
  'vehicle.vehicle_channel_locks': VehicleChannelLocksTable;
  'listing.listings': ListingsTable;
  'listing.listing_report_pdfs': ListingReportPdfsTable;
  'listing.listing_prices': ListingPricesTable;
  'listing.listing_media': ListingMediaTable;
  'listing.wishlists': WishlistsTable;
  'listing.enquiries': EnquiriesTable;
  'commerce.test_drives': TestDrivesTable;
  'commerce.reservations': ReservationsTable;
  'commerce.sale_orders': SaleOrdersTable;
  'commerce.payments': PaymentsTable;
  'commerce.refunds': RefundsTable;
  'platform.webhook_events': WebhookEventsTable;
  'vehicle.vehicle_documents': VehicleDocumentsTable;
  'vehicle.vehicle_ownerships': VehicleOwnershipsTable;
  'acquisition.valuations': ValuationsTable;
  'acquisition.routing_rule_sets': RoutingRuleSetsTable;
  'acquisition.routing_evaluations': RoutingEvaluationsTable;
  'acquisition.route_decisions': RouteDecisionsTable;
  'acquisition.purchase_offers': PurchaseOffersTable;
  'acquisition.purchase_orders': PurchaseOrdersTable;
  'acquisition.po_document_checklist': PoDocumentChecklistTable;
  'inventory.inventory_units': InventoryUnitsTable;
  'inventory.intake_cars': IntakeCarsTable;
  'inventory.intake_car_photos': { intake_id: string; shot_code: string; media_id: string; captured_at: Timestamp };
  'finance.ledger_accounts': LedgerAccountsTable;
  'finance.journal_entries': JournalEntriesTable;
  'finance.journal_lines': JournalLinesTable;
  'finance.expenses': ExpensesTable;
  'finance.payouts': PayoutsTable;
  'finance.bank_accounts': BankAccountsTable;
  'finance.payout_attempts': PayoutAttemptsTable;
  'inspection.checklist_templates': ChecklistTemplatesTable;
  'inspection.checklist_sections': ChecklistSectionsTable;
  'inspection.checklist_items': ChecklistItemsTable;
  'inspection.shot_requirements': ShotRequirementsTable;
  'inspection.inspection_jobs': InspectionJobsTable;
  'inspection.inspections': InspectionsTable;
  'inspection.integrity_flags': IntegrityFlagsTable;
  'inspection.inspection_answers': InspectionAnswersTable;
  'inspection.damage_marks': DamageMarksTable;
  'inspection.tyre_readings': TyreReadingsTable;
  'inspection.template_tyre_positions': { template_id: string; position: string; required: boolean; sort: number };
  'vehicle.categories': { code: string; label_en: string; label_ta: string; usage_unit: 'km' | 'hours'; enabled: boolean };
  'inspection.obd_codes': ObdCodesTable;
  'inspection.inspection_media': InspectionMediaTable;
  'media.photo_masks': PhotoMasksTable;
  'inspection.qc_reviews': QcReviewsTable;
  'inspection.qc_findings': QcFindingsTable;
  'inspection.inspection_reports': InspectionReportsTable;
  'inspection.inspection_quarantine': InspectionQuarantineTable;
  'platform.audit_log': AuditLogTable;
  'platform.status_transitions': StatusTransitionsTable;
  'platform.outbox_events': OutboxEventsTable;
  'platform.idempotency_keys': IdempotencyKeysTable;
  'identity.users': UsersTable;
  'identity.otp_challenges': OtpChallengesTable;
  'identity.sessions': SessionsTable;
  'identity.user_mfa': UserMfaTable;
  'identity.roles': RolesTable;
  'identity.role_assignments': RoleAssignmentsTable;
  'identity.parties': PartiesTable;
  'identity.staff_profiles': StaffProfilesTable;
  'identity.staff_devices': StaffDevicesTable;
  'identity.user_devices': UserDevicesTable;
  'media.media_objects': MediaObjectsTable;
  'media.media_access_log': MediaAccessLogTable;
  'notify.notifications': NotificationsTable;
  'ops.ops_tasks': OpsTasksTable;
  'ops.system_settings': SystemSettingsTable;
  'vehicle.rto_transfers': RtoTransfersTable;
  'vehicle.registration_lookups': RegistrationLookupsTable;
  'commerce.addon_products': AddonProductsTable;
  'commerce.sale_order_items': SaleOrderItemsTable;
  'listing.saved_searches': SavedSearchesTable;
  'vehicle.rto_transfer_documents': RtoTransferDocumentsTable;
  'vehicle.cities': CitiesTable;
  'vehicle.hubs': HubsTable;
  'vehicle.makes': MakesTable;
  'vehicle.models': ModelsTable;
  'vehicle.variants': VariantsTable;
  'vehicle.vehicles': VehiclesTable;
  'vehicle.vehicle_details': VehicleDetailsTable;
  'vehicle.vehicle_features': VehicleFeaturesTable;
  'vehicle.vehicle_odometer_readings': OdometerReadingsTable;
  'acquisition.acquisition_cases': AcquisitionCasesTable;
  'acquisition.case_submissions': CaseSubmissionsTable;
}

export type UserRow = Selectable<UsersTable>;
export type SessionRow = Selectable<SessionsTable>;
export type MediaRow = Selectable<MediaObjectsTable>;
export type CaseRow = Selectable<AcquisitionCasesTable>;
export type NewAudit = Insertable<AuditLogTable>;
