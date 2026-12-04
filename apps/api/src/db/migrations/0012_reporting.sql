-- Phase 7: management reporting, accounting export, inspector auto-assignment. See ADR 0007.

-- Date-range reporting over the ledger and the funnel.
create index if not exists journal_entries_fiscal_idx on finance.journal_entries (fiscal_date);
create index if not exists journal_lines_account_idx on finance.journal_lines (account_code, entry_id);
create index if not exists acquisition_cases_created_idx on acquisition.acquisition_cases (created_at);
create index if not exists route_decisions_decided_idx on acquisition.route_decisions (decided_at);
create index if not exists inspection_jobs_assignee_day_idx on inspection.inspection_jobs (assignee_id, scheduled_start)
  where status not in ('cancelled');

insert into identity.permissions (code) values ('reports.read');
insert into identity.role_permissions (role_id, permission_id)
select r.id, p.id from identity.roles r, identity.permissions p
where p.code = 'reports.read' and r.code in ('admin', 'finance', 'pricing_manager');
