-- Platform foundations: schemas, application role privileges, shared kernel tables.
-- See docs/architecture/05-data-model.md §1, §3.1 and docs/architecture/06-security.md §4.

-- The restricted application role. Created with a password by tools/db/setup.mjs locally;
-- created NOLOGIN here if missing (CI, fresh environments) so grants always apply.
do $$
begin
  if not exists (select from pg_roles where rolname = 'td_app') then
    create role td_app nologin;
  end if;
end $$;

create extension if not exists pg_trgm;
create extension if not exists btree_gist;

create schema if not exists platform;
create schema if not exists identity;
create schema if not exists vehicle;
create schema if not exists acquisition;
create schema if not exists media;
create schema if not exists notify;
create schema if not exists ops;
-- pg-boss keeps its queue tables here; the worker connects as td_app and manages them.
create schema if not exists pgboss authorization td_app;

-- td_app gets DML on business tables created by the migrator in these schemas.
-- Append-only tables revoke UPDATE/DELETE explicitly after creation.
do $$
declare s text;
begin
  foreach s in array array['platform','identity','vehicle','acquisition','media','notify','ops'] loop
    execute format('grant usage on schema %I to td_app', s);
    execute format('alter default privileges in schema %I grant select, insert, update, delete on tables to td_app', s);
    execute format('alter default privileges in schema %I grant usage, select on sequences to td_app', s);
  end loop;
end $$;

-- Guard used by every append-only table (second line of defence behind grants).
create or replace function platform.forbid_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'Table %.% is append-only: % is not allowed', tg_table_schema, tg_table_name, tg_op
    using errcode = 'insufficient_privilege';
end $$;

create table platform.audit_log (
  id            uuid primary key default gen_random_uuid(),
  occurred_at   timestamptz not null default now(),
  actor_user_id uuid,
  actor_type    text not null check (actor_type in ('user', 'system', 'webhook')),
  action        text not null,
  entity_type   text not null,
  entity_id     uuid,
  before        jsonb,
  after         jsonb,
  ip            inet,
  user_agent    text,
  request_id    text
);
create index audit_log_entity_idx on platform.audit_log (entity_type, entity_id, occurred_at);
create index audit_log_actor_idx on platform.audit_log (actor_user_id, occurred_at);

create table platform.status_transitions (
  id            uuid primary key default gen_random_uuid(),
  entity_type   text not null,
  entity_id     uuid not null,
  from_status   text,
  to_status     text not null,
  event         text not null,
  actor_user_id uuid,
  reason        text,
  metadata      jsonb,
  occurred_at   timestamptz not null default now()
);
create index status_transitions_entity_idx on platform.status_transitions (entity_type, entity_id, occurred_at);

create table platform.outbox_events (
  id              uuid primary key default gen_random_uuid(),
  aggregate_type  text not null,
  aggregate_id    uuid not null,
  event_type      text not null,
  payload         jsonb not null default '{}'::jsonb,
  occurred_at     timestamptz not null default now(),
  dispatched_at   timestamptz,
  attempts        int not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error      text
);
create index outbox_pending_idx on platform.outbox_events (next_attempt_at) where dispatched_at is null;

create table platform.idempotency_keys (
  id              uuid primary key default gen_random_uuid(),
  scope           text not null,
  key             text not null,
  request_hash    text not null,
  state           text not null default 'in_progress' check (state in ('in_progress', 'completed')),
  response_status int,
  response_body   jsonb,
  created_at      timestamptz not null default now(),
  expires_at      timestamptz not null default now() + interval '7 days',
  unique (scope, key)
);

create table platform.webhook_events (
  id                uuid primary key default gen_random_uuid(),
  provider          text not null,
  provider_event_id text not null,
  event_type        text not null,
  payload           jsonb not null,
  signature_valid   boolean not null,
  received_at       timestamptz not null default now(),
  processed_at      timestamptz,
  error             text,
  unique (provider, provider_event_id)
);

create table platform.sequences (
  name       text primary key,
  next_value bigint not null
);

-- Human-readable numbers, e.g. platform.next_number('CASE') → 'CASE-2026-000001' (resets yearly).
create or replace function platform.next_number(p_prefix text) returns text
language plpgsql as $$
declare
  v_year text := to_char(now() at time zone 'Asia/Kolkata', 'YYYY');
  v_name text := p_prefix || '-' || v_year;
  v_value bigint;
begin
  insert into platform.sequences (name, next_value) values (v_name, 2)
  on conflict (name) do update set next_value = platform.sequences.next_value + 1
  returning next_value - 1 into v_value;
  return v_name || '-' || lpad(v_value::text, 6, '0');
end $$;
grant execute on function platform.next_number(text) to td_app;

-- Append-only enforcement
revoke update, delete on platform.audit_log, platform.status_transitions, platform.webhook_events from td_app;
grant update (processed_at, error) on platform.webhook_events to td_app;
create trigger audit_log_append_only before update or delete on platform.audit_log
  for each row execute function platform.forbid_mutation();
create trigger status_transitions_append_only before update or delete on platform.status_transitions
  for each row execute function platform.forbid_mutation();
