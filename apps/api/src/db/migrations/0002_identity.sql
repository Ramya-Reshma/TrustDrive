-- Identity: users, sessions, OTP, roles & permissions, parties, staff, devices, MFA, consents.
-- See docs/architecture/05-data-model.md §3.2 and docs/architecture/06-security.md.

create table identity.users (
  id                uuid primary key default gen_random_uuid(),
  phone_e164        text not null unique check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  phone_verified_at timestamptz,
  name              text,
  email             text unique,
  status            text not null default 'active' check (status in ('active', 'suspended', 'deleted')),
  created_at        timestamptz not null default now(),
  last_login_at     timestamptz,
  version           int not null default 1
);

create table identity.otp_challenges (
  id          uuid primary key default gen_random_uuid(),
  phone_e164  text not null,
  purpose     text not null check (purpose in ('login', 'confirm_action')),
  code_hash   text not null,
  attempts    int not null default 0,
  max_attempts int not null default 5,
  ip          inet,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  consumed_at timestamptz
);
create index otp_challenges_phone_idx on identity.otp_challenges (phone_e164, created_at desc);
create index otp_challenges_ip_idx on identity.otp_challenges (ip, created_at desc);

create table identity.sessions (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references identity.users (id),
  token_hash      text not null unique,
  client          text not null check (client in ('web', 'mobile')),
  device_id       uuid,
  ip              inet,
  user_agent      text,
  created_at      timestamptz not null default now(),
  last_seen_at    timestamptz not null default now(),
  expires_at      timestamptz not null,
  idle_timeout_s  int,
  mfa_verified_at timestamptz,
  revoked_at      timestamptz
);
create index sessions_user_idx on identity.sessions (user_id) where revoked_at is null;

create table identity.user_mfa (
  user_id        uuid primary key references identity.users (id),
  secret_enc     text not null,
  enrolled_at    timestamptz,
  last_used_step bigint not null default 0,
  created_at     timestamptz not null default now()
);

create table identity.roles (
  id   uuid primary key default gen_random_uuid(),
  code text not null unique
);
create table identity.permissions (
  id   uuid primary key default gen_random_uuid(),
  code text not null unique
);
create table identity.role_permissions (
  role_id       uuid not null references identity.roles (id),
  permission_id uuid not null references identity.permissions (id),
  primary key (role_id, permission_id)
);

create table identity.role_assignments (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references identity.users (id),
  role_id     uuid not null references identity.roles (id),
  scope_type  text not null default 'global' check (scope_type in ('global', 'city', 'hub', 'organisation')),
  scope_id    uuid,
  granted_by  uuid references identity.users (id),
  granted_at  timestamptz not null default now(),
  revoked_by  uuid references identity.users (id),
  revoked_at  timestamptz,
  check ((scope_type = 'global') = (scope_id is null))
);
create unique index role_assignments_active_uq on identity.role_assignments
  (user_id, role_id, scope_type, coalesce(scope_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where revoked_at is null;
create index role_assignments_user_idx on identity.role_assignments (user_id) where revoked_at is null;

-- A party is whoever owns vehicles, pays or gets paid (person or organisation).
create table identity.parties (
  id           uuid primary key default gen_random_uuid(),
  type         text not null check (type in ('person', 'organisation')),
  display_name text,
  user_id      uuid unique references identity.users (id),
  kyc_status   text not null default 'none' check (kyc_status in ('none', 'pending', 'verified', 'rejected')),
  created_at   timestamptz not null default now()
);

create table identity.staff_profiles (
  user_id          uuid primary key references identity.users (id),
  employee_code    text not null unique,
  hub_id           uuid,
  skills           text[] not null default '{}',
  max_jobs_per_day int,
  active           boolean not null default true,
  created_at       timestamptz not null default now()
);

create table identity.staff_devices (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null references identity.users (id),
  device_fingerprint text not null,
  platform           text not null check (platform in ('android', 'ios')),
  model              text,
  app_version        text,
  push_token         text,
  status             text not null default 'pending' check (status in ('pending', 'approved', 'revoked')),
  approved_by        uuid references identity.users (id),
  approved_at        timestamptz,
  revoked_at         timestamptz,
  created_at         timestamptz not null default now(),
  version            int not null default 1
);
create unique index staff_devices_active_uq on identity.staff_devices (user_id, device_fingerprint)
  where status <> 'revoked';

create table identity.consents (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references identity.users (id),
  purpose      text not null,
  version      text not null,
  granted_at   timestamptz not null default now(),
  withdrawn_at timestamptz
);

-- Seed roles and permissions (keep in sync with packages/domain/src/permissions.ts).
insert into identity.roles (code) values
  ('customer'), ('seller'), ('dealer_member'), ('inspector'), ('senior_inspector'), ('qc_reviewer'),
  ('qc_lead'), ('ops'), ('pricing_manager'), ('admin'), ('finance'), ('super_admin');

insert into identity.permissions (code) values
  ('identity.staff.manage'), ('identity.role.assign'), ('identity.role.assign_privileged'),
  ('identity.device.manage'), ('acquisition.case.read'), ('acquisition.case.manage'),
  ('acquisition.route.decide'), ('acquisition.route.override'), ('ops.task.read'), ('ops.task.manage'),
  ('catalog.manage'), ('settings.manage'), ('media.restricted.read'), ('audit.read');

insert into identity.role_permissions (role_id, permission_id)
select r.id, p.id from (values
  ('qc_reviewer', 'acquisition.case.read'),
  ('qc_lead', 'acquisition.case.read'), ('qc_lead', 'identity.device.manage'),
  ('ops', 'acquisition.case.read'), ('ops', 'acquisition.case.manage'), ('ops', 'ops.task.read'),
  ('ops', 'ops.task.manage'), ('ops', 'media.restricted.read'),
  ('pricing_manager', 'acquisition.case.read'), ('pricing_manager', 'ops.task.read'),
  ('admin', 'identity.staff.manage'), ('admin', 'identity.role.assign'), ('admin', 'identity.device.manage'),
  ('admin', 'acquisition.case.read'), ('admin', 'acquisition.case.manage'), ('admin', 'acquisition.route.decide'),
  ('admin', 'acquisition.route.override'), ('admin', 'ops.task.read'), ('admin', 'ops.task.manage'),
  ('admin', 'catalog.manage'), ('admin', 'settings.manage'), ('admin', 'media.restricted.read'),
  ('admin', 'audit.read'),
  ('finance', 'acquisition.case.read'), ('finance', 'audit.read'),
  ('super_admin', 'identity.staff.manage'), ('super_admin', 'identity.role.assign'),
  ('super_admin', 'identity.role.assign_privileged'), ('super_admin', 'identity.device.manage'),
  ('super_admin', 'acquisition.case.read'), ('super_admin', 'ops.task.read'), ('super_admin', 'catalog.manage'),
  ('super_admin', 'settings.manage'), ('super_admin', 'audit.read')
) as m(role_code, perm_code)
join identity.roles r on r.code = m.role_code
join identity.permissions p on p.code = m.perm_code;
