-- Every session belongs to one application (TrustDrive, Partners, Inspector, Admin), and the API accepts it only on
-- that application's routes (packages/domain/src/apps.ts). Sessions from before this change have no application,
-- so they are ended: everyone signs in once more.
alter table identity.sessions add column app text;
update identity.sessions set app = case when client = 'mobile' then 'inspector' else 'trustdrive' end,
                             revoked_at = coalesce(revoked_at, now());
alter table identity.sessions alter column app set not null;
alter table identity.sessions add constraint sessions_app_check check (app in ('trustdrive', 'partners', 'inspector', 'admin'));
