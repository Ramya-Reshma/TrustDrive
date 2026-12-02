#!/bin/sh
# Runs once when the staging database volume is created: the restricted application role.
# Migrations run as the postgres owner; the API and worker connect as td_app (DML only).
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<SQL
create role td_app login password '${TD_APP_PASSWORD}';
grant connect on database ${POSTGRES_DB} to td_app;
SQL
