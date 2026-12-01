-- pg-boss tables are installed by the migrator (see src/scripts/migrate.ts), never by the app role.
-- The worker (td_app) only needs DML on them.
alter schema pgboss owner to current_user;
grant usage on schema pgboss to td_app;
alter default privileges in schema pgboss grant select, insert, update, delete on tables to td_app;
alter default privileges in schema pgboss grant usage, select on sequences to td_app;
alter default privileges in schema pgboss grant execute on functions to td_app;
