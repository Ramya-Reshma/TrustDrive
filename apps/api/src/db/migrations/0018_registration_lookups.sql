-- Registration (VAHAN) lookups through a licensed data provider. See ADR 0013.

create table vehicle.registration_lookups (
  id              uuid primary key default gen_random_uuid(),
  vehicle_id      uuid not null references vehicle.vehicles (id),
  registration    text not null,
  provider        text not null,
  trigger         text not null check (trigger in ('seller_intake', 'staff')),
  requested_by    uuid references identity.users (id),
  found           boolean not null,
  record          jsonb not null,
  flags           jsonb not null default '[]',
  blocking        boolean not null default false,
  accepted_by     uuid references identity.users (id),
  accepted_reason text,
  accepted_at     timestamptz,
  created_at      timestamptz not null default now()
);
create index registration_lookups_vehicle_idx on vehicle.registration_lookups (vehicle_id, created_at desc);

insert into identity.permissions (code) values ('vehicle.lookup');
insert into identity.role_permissions (role_id, permission_id)
select r.id, p.id from identity.roles r, identity.permissions p
where p.code = 'vehicle.lookup' and r.code in ('ops', 'admin', 'pricing_manager');
