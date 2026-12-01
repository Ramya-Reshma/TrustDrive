-- Media objects, notifications and the ops work queue.

create table media.media_objects (
  id                 uuid primary key,                -- client-generated (offline-safe, idempotent)
  bucket             text not null check (bucket in ('private', 'public')),
  object_key         text not null unique,
  mime               text not null,
  bytes              bigint not null check (bytes > 0),
  sha256             text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  sensitivity        text not null check (sensitivity in ('public', 'internal', 'restricted')),
  owner_context_type text not null,
  owner_context_id   uuid,
  uploaded_by        uuid not null references identity.users (id),
  status             text not null default 'pending'
                     check (status in ('pending', 'uploaded', 'processed', 'quarantined', 'deleted')),
  created_at         timestamptz not null default now(),
  uploaded_at        timestamptz,
  version            int not null default 1
);
create index media_objects_context_idx on media.media_objects (owner_context_type, owner_context_id);
create index media_objects_sha_idx on media.media_objects (owner_context_type, owner_context_id, sha256);
create index media_objects_uploader_idx on media.media_objects (uploaded_by, created_at desc);

create table media.media_access_log (
  id          uuid primary key default gen_random_uuid(),
  media_id    uuid not null references media.media_objects (id),
  user_id     uuid not null references identity.users (id),
  purpose     text,
  accessed_at timestamptz not null default now()
);
revoke update, delete on media.media_access_log from td_app;
create trigger media_access_log_append_only before update or delete on media.media_access_log
  for each row execute function platform.forbid_mutation();

create table notify.notifications (
  id                  uuid primary key default gen_random_uuid(),
  dedupe_key          text unique,
  template_code       text not null,
  channel             text not null check (channel in ('sms', 'whatsapp', 'push', 'email')),
  recipient_user_id   uuid references identity.users (id),
  to_address          text not null,
  payload             jsonb not null default '{}'::jsonb,
  status              text not null default 'queued' check (status in ('queued', 'sent', 'delivered', 'failed')),
  provider_message_id text unique,
  attempts            int not null default 0,
  last_error          text,
  created_at          timestamptz not null default now(),
  sent_at             timestamptz
);
create index notifications_status_idx on notify.notifications (status, created_at);

create table ops.ops_tasks (
  id           uuid primary key default gen_random_uuid(),
  type         text not null,
  entity_type  text not null,
  entity_id    uuid not null,
  title        text not null,
  city_id      uuid,
  assignee_id  uuid references identity.users (id),
  due_at       timestamptz,
  status       text not null default 'open' check (status in ('open', 'done', 'cancelled')),
  priority     int not null default 3,
  created_at   timestamptz not null default now(),
  completed_at timestamptz,
  completed_by uuid references identity.users (id),
  version      int not null default 1
);
-- One open task of a given type per entity (prevents duplicate "call seller" tasks).
create unique index ops_tasks_open_uq on ops.ops_tasks (type, entity_id) where status = 'open';
create index ops_tasks_queue_idx on ops.ops_tasks (assignee_id, status, due_at);
create index ops_tasks_city_idx on ops.ops_tasks (city_id, status, due_at);

create table ops.system_settings (
  key        text not null,
  version    int not null,
  value      jsonb not null,
  changed_by uuid references identity.users (id),
  changed_at timestamptz not null default now(),
  primary key (key, version)
);
