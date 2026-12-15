-- Undo of 0036_dealer_onboarding.sql. Hand-written; NEVER run automatically (the migrator only reads db/migrations).
-- Tested by dealer-onboarding.test.ts inside a rolled-back transaction. To run it for real (operator, on purpose):
--   psql "$DATABASE_URL_MIGRATOR" -1 -f apps/api/src/db/migrations-down/0036_dealer_onboarding.down.sql
--   delete from migrations.applied where name = '0036_dealer_onboarding.sql';
-- The old checks do not allow dealers still onboarding or the new KYC document rows: those dealers go back to
-- 'applied' and the KYC rows are removed (the media files stay, private).

delete from identity.dealer_documents
 where doc_type in ('aadhaar_front', 'aadhaar_back', 'owner_selfie', 'shop_photo', 'signed_agreement');
update identity.dealer_profiles set status = 'applied' where status = 'onboarding';

drop table identity.dealer_esign_requests;
drop table identity.dealer_onboarding;

alter table identity.dealer_documents drop constraint dealer_documents_doc_type_check;
alter table identity.dealer_documents add constraint dealer_documents_doc_type_check
  check (doc_type in ('gstin_certificate', 'pan_card', 'trade_licence', 'cancelled_cheque'));

alter table identity.dealer_profiles drop column trial_ends_at;
alter table identity.dealer_profiles drop constraint dealer_profiles_status_check;
alter table identity.dealer_profiles add constraint dealer_profiles_status_check
  check (status in ('applied', 'active', 'suspended', 'rejected'));
