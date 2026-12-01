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
  created_at: Generated<Date>;
  last_login_at: TimestampNullable;
  version: Generated<number>;
}

export interface OtpChallengesTable {
  id: Generated<string>;
  phone_e164: string;
  purpose: 'login' | 'confirm_action';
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
  device_id: string | null;
  ip: string | null;
  user_agent: string | null;
  created_at: Generated<Date>;
  last_seen_at: Generated<Date>;
  expires_at: Timestamp;
  idle_timeout_s: number | null;
  mfa_verified_at: TimestampNullable;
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
  version: Generated<number>;
}

export interface MediaAccessLogTable {
  id: Generated<string>;
  media_id: string;
  user_id: string;
  purpose: string | null;
  accessed_at: Generated<Date>;
}

export interface NotificationsTable {
  id: Generated<string>;
  dedupe_key: string | null;
  template_code: string;
  channel: 'sms' | 'whatsapp' | 'push' | 'email';
  recipient_user_id: string | null;
  to_address: string;
  payload: Json;
  status: Generated<'queued' | 'sent' | 'delivered' | 'failed'>;
  provider_message_id: string | null;
  attempts: Generated<number>;
  last_error: string | null;
  created_at: Generated<Date>;
  sent_at: TimestampNullable;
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
  id: Generated<string>;
  make_id: string;
  name: string;
  slug: string;
  body_type: string | null;
}

export interface VehiclesTable {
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
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  version: Generated<number>;
}

export interface OdometerReadingsTable {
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

export interface Database {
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
  'media.media_objects': MediaObjectsTable;
  'media.media_access_log': MediaAccessLogTable;
  'notify.notifications': NotificationsTable;
  'ops.ops_tasks': OpsTasksTable;
  'vehicle.cities': CitiesTable;
  'vehicle.hubs': HubsTable;
  'vehicle.makes': MakesTable;
  'vehicle.models': ModelsTable;
  'vehicle.vehicles': VehiclesTable;
  'vehicle.vehicle_odometer_readings': OdometerReadingsTable;
  'acquisition.acquisition_cases': AcquisitionCasesTable;
  'acquisition.case_submissions': CaseSubmissionsTable;
}

export type UserRow = Selectable<UsersTable>;
export type SessionRow = Selectable<SessionsTable>;
export type MediaRow = Selectable<MediaObjectsTable>;
export type CaseRow = Selectable<AcquisitionCasesTable>;
export type NewAudit = Insertable<AuditLogTable>;
