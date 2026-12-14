-- Undo of 0035_plate_masking.sql. Hand-written; NEVER run automatically (the migrator only reads db/migrations).
-- Tested by plate-mask-migration.test.ts inside a rolled-back transaction. To run it for real (operator, on purpose):
--   psql "$DATABASE_URL_MIGRATOR" -f apps/api/src/db/migrations-down/0035_plate_masking.down.sql
--   delete from migrations.applied where name = '0035_plate_masking.sql';
-- Masked copies stay in media.media_objects and storage (they are private); only the bookkeeping goes.

delete from identity.role_permissions where permission_id in (select id from identity.permissions where code = 'media.plate_mask.review');
delete from identity.permissions where code = 'media.plate_mask.review';
alter table listing.listing_media drop column if exists mask_id;
drop table if exists media.photo_masks;
