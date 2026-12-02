-- Launch readiness: the application role may read which migrations are applied (system health page),
-- and pg-boss job state (failed-job count). Read-only.
grant usage on schema migrations to td_app;
grant select on migrations.applied to td_app;
