-- Hand-written, never run automatically. Stops with an error while agreements signed with a phone code exist
-- (they have no Aadhaar digits to restore). Afterwards:
--   delete from migrations.applied where name = '0039_agreement_phone_otp.sql';
alter table identity.dealer_esign_requests drop constraint dealer_esign_signer_chk;
alter table identity.dealer_esign_requests drop column phone_last4;
alter table identity.dealer_esign_requests alter column aadhaar_last4 set not null;
